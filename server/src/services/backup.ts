import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from '../config.js';
import type { DB } from '../db.js';
import type { TelegramApi } from '../telegram/botApi.js';
import { escapeHtml } from '../telegram/notify.js';

/**
 * Резервные копии базы SQLite. Копия делается штатным механизмом SQLite (безопасно при работающем сервере),
 * сжимается и хранится в BACKUPS_DIR (последние BACKUP_KEEP штук) и отправляется администраторам в Telegram.
 */

const MSK_OFFSET_MS = 3 * 60 * 60 * 1000; // Москва: UTC+3 без перехода на летнее время

export function mskDate(d: Date): string {
  return new Date(d.getTime() + MSK_OFFSET_MS).toISOString().slice(0, 10);
}

function mskStamp(d: Date): string {
  const iso = new Date(d.getTime() + MSK_OFFSET_MS).toISOString();
  return `${iso.slice(0, 10)}_${iso.slice(11, 13)}${iso.slice(14, 16)}`;
}

/** Через сколько миллисекунд наступит ближайшее hour:00 по Москве. */
export function msUntilNextRun(now: Date, hourMsk: number): number {
  const msk = new Date(now.getTime() + MSK_OFFSET_MS);
  const target = new Date(msk);
  target.setUTCHours(hourMsk, 0, 0, 0);
  if (target.getTime() <= msk.getTime()) target.setUTCDate(target.getUTCDate() + 1);
  return target.getTime() - msk.getTime();
}

const PREFIX = 'shop-backup-';

export interface BackupFile {
  path: string;
  filename: string;
  bytes: number;
  createdAt: Date;
}

export async function createBackup(db: DB, dir: string, keep: number, now = new Date()): Promise<BackupFile> {
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.tmp-${process.pid}-${now.getTime()}.db`);
  let filename = `${PREFIX}${mskStamp(now)}.db.gz`;
  if (fs.existsSync(path.join(dir, filename))) filename = `${PREFIX}${mskStamp(now)}-${now.getTime()}.db.gz`;
  const target = path.join(dir, filename);
  try {
    await db.backup(tmp);
    await pipeline(fs.createReadStream(tmp), zlib.createGzip({ level: 9 }), fs.createWriteStream(target, { flags: 'wx' }));
  } finally {
    await fsp.rm(tmp, { force: true });
  }
  await pruneBackups(dir, keep);
  const { size } = await fsp.stat(target);
  return { path: target, filename, bytes: size, createdAt: now };
}

export async function listBackups(dir: string): Promise<string[]> {
  const files = await fsp.readdir(dir).catch(() => [] as string[]);
  return files.filter((f) => f.startsWith(PREFIX) && f.endsWith('.db.gz')).sort();
}

async function pruneBackups(dir: string, keep: number) {
  const files = await listBackups(dir);
  for (const f of files.slice(0, Math.max(0, files.length - keep))) await fsp.rm(path.join(dir, f), { force: true });
}

function formatSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} КБ` : `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}

export function backupCaption(db: DB, file: BackupFile, shopName: string): string {
  const count = (sql: string) => (db.prepare(sql).get() as { c: number }).c;
  const products = count('SELECT COUNT(*) AS c FROM products WHERE deleted_at IS NULL');
  const orders = count('SELECT COUNT(*) AS c FROM orders');
  const receipts = count(`SELECT COUNT(*) AS c FROM supplier_receipts WHERE status = 'applied'`);
  const [d, t] = mskStamp(file.createdAt).split('_') as [string, string];
  return [
    `💾 <b>Резервная копия базы ${escapeHtml(shopName)}</b>`,
    `${d.split('-').reverse().join('.')} ${t.slice(0, 2)}:${t.slice(2)} (МСК), ${formatSize(file.bytes)}`,
    `Товаров: ${products} · заказов: ${orders} · проведённых поступлений: ${receipts}`,
    '',
    'Сохраните файл (например, в «Избранное»). В нём контакты покупателей — не пересылайте его посторонним.',
  ].join('\n');
}

/** Делает копию и отправляет её получателям. Возвращает, скольким удалось отправить. */
export async function runBackup(
  db: DB,
  config: AppConfig,
  api: TelegramApi | null,
  log: FastifyBaseLogger,
  chatIds: number[] = config.backupChatIds,
): Promise<{ file: BackupFile; sent: number; failed: number }> {
  const file = await createBackup(db, config.backupsDir, config.backupKeep);
  let sent = 0;
  let failed = 0;
  if (api) {
    const buf = await fsp.readFile(file.path);
    const caption = backupCaption(db, file, config.shopName);
    for (const chatId of chatIds) {
      try {
        await api.sendDocument(chatId, buf, file.filename, caption);
        sent++;
      } catch (err) {
        failed++;
        log.warn({ chatId, err: (err as Error).message }, 'Не удалось отправить резервную копию (администратор должен нажать /start у бота)');
      }
    }
  }
  log.info({ file: file.filename, bytes: file.bytes, sent, failed }, 'Резервная копия базы создана');
  return { file, sent, failed };
}

/**
 * Ежедневная копия в BACKUP_HOUR_MSK. Если сервер был выключен в это время и сегодняшней копии нет —
 * копия делается через минуту после запуска.
 */
export function startBackupScheduler(db: DB, config: AppConfig, api: TelegramApi | null, log: FastifyBaseLogger): () => void {
  if (!config.backupEnabled) return () => {};
  let timer: NodeJS.Timeout | undefined;
  const schedule = (ms: number) => {
    timer = setTimeout(() => {
      runBackup(db, config, api, log)
        .catch((err) => log.error({ err: (err as Error).message }, 'Ошибка резервного копирования'))
        .finally(() => schedule(msUntilNextRun(new Date(), config.backupHourMsk)));
    }, ms);
    timer.unref();
  };
  void listBackups(config.backupsDir).then((files) => {
    const now = new Date();
    const today = mskDate(now);
    const hasToday = files.some((f) => f.startsWith(`${PREFIX}${today}`));
    const mskHour = new Date(now.getTime() + MSK_OFFSET_MS).getUTCHours();
    schedule(!hasToday && mskHour >= config.backupHourMsk ? 60_000 : msUntilNextRun(now, config.backupHourMsk));
  });
  return () => clearTimeout(timer);
}
