import crypto from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import type { AppConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { formatRub } from '../money.js';
import { runBackup } from '../services/backup.js';
import { createReceiptFromPdf, type CreatedReceipt } from '../services/receipts.js';
import { webhookSecret, type TelegramApi } from './botApi.js';
import { escapeHtml } from './notify.js';

export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

interface TgUser {
  id: number;
  is_bot?: boolean;
  username?: string;
}
interface TgMessage {
  message_id: number;
  from?: TgUser;
  chat: { id: number; type: string };
  text?: string;
  document?: { file_id: string; file_name?: string; mime_type?: string; file_size?: number };
  photo?: unknown[];
}
interface TgUpdate {
  update_id: number;
  message?: TgMessage;
}

function appBase(config: AppConfig): string | null {
  return config.appUrl?.startsWith('https://') ? config.appUrl.replace(/\/$/, '') : null;
}

function webAppButton(config: AppConfig, text: string, pathname: string) {
  const base = appBase(config);
  return base ? { text, web_app: { url: `${base}${pathname}` } } : null;
}

function keyboard(...buttons: ({ text: string } | null)[]) {
  const rows = buttons.filter((b): b is { text: string } => b !== null).map((b) => [b]);
  return rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
}

export function receiptReplyText(r: CreatedReceipt, shopName: string): string {
  if (r.duplicate) {
    return r.status === 'applied'
      ? `ℹ️ Эта накладная уже загружалась и проведена (поступление №${r.id}). Повторно остатки не добавлены.`
      : `ℹ️ Эта накладная уже загружена — черновик поступления №${r.id}. Откройте его, проверьте и проведите.`;
  }
  const lines = [`📦 <b>Поступление №${r.id}</b> — черновик (${escapeHtml(shopName)})`];
  if (r.itemsCount === 0) {
    lines.push('', 'Позиции распознать не удалось. Откройте черновик и внесите их вручную.');
  } else {
    lines.push(
      '',
      `Распознано позиций: ${r.itemsCount} на ${formatRub(r.totalCostKopecks)} (закупка).`,
      `Пополнение существующих товаров: ${r.restockCount}`,
      `Новые товары: ${r.createCount}`,
      '',
      'Остатки ещё не изменены. Проверьте позиции, укажите цены продажи и обложки для новых товаров и нажмите «Провести».',
    );
  }
  for (const w of r.warnings) lines.push(`⚠️ ${escapeHtml(w)}`);
  return lines.join('\n');
}

/** Обработка одного обновления от Telegram. Ошибки не выбрасываются наружу. */
export async function handleUpdate(ctx: AppContext, api: TelegramApi, update: TgUpdate, log: FastifyBaseLogger): Promise<void> {
  const { config, db } = ctx;
  const msg = update.message;
  if (!msg?.from || msg.from.is_bot) return;
  // Работаем только в личных сообщениях: в группах бот лишь отправляет уведомления.
  if (msg.chat.type !== 'private') return;

  const isAdmin = config.adminTelegramIds.has(msg.from.id);
  const reply = (text: string, extra: Record<string, unknown> = {}) =>
    api.call('sendMessage', {
      chat_id: msg.chat.id,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
      ...extra,
    });
  const shopButton = webAppButton(config, `Открыть ${config.shopName}`, '/');
  const receiptsButton = webAppButton(config, 'Поступления', '/admin/receipts');

  try {
    if (msg.document) {
      if (!isAdmin) {
        await reply('Загрузка накладных доступна только администраторам магазина.', keyboard(shopButton));
        return;
      }
      const d = msg.document;
      const looksPdf = d.mime_type === 'application/pdf' || /\.pdf$/i.test(d.file_name ?? '');
      if (!looksPdf) {
        await reply('Пришлите накладную файлом в формате PDF.', keyboard(receiptsButton));
        return;
      }
      if ((d.file_size ?? 0) > MAX_RECEIPT_BYTES) {
        await reply('Файл больше 10 МБ — такой не принимаю. Загрузите PDF поменьше или внесите позиции вручную.', keyboard(receiptsButton));
        return;
      }
      const file = await api.call<{ file_path?: string }>('getFile', { file_id: d.file_id });
      if (!file.file_path) throw new Error('getFile без file_path');
      const buf = await api.downloadFile(file.file_path, MAX_RECEIPT_BYTES);
      let created: CreatedReceipt;
      try {
        created = await createReceiptFromPdf(db, config.receiptsDir, buf, {
          filename: d.file_name ?? null,
          source: 'telegram',
          actor: `admin:tg:${msg.from.id}`,
        });
      } catch (err) {
        if (err instanceof HttpError) {
          await reply(`Не получилось: ${escapeHtml(err.message)}`, keyboard(receiptsButton));
          return;
        }
        throw err;
      }
      await reply(
        receiptReplyText(created, config.shopName),
        keyboard(webAppButton(config, created.status === 'applied' ? 'Посмотреть поступление' : 'Проверить и провести', `/admin/receipts/${created.id}`)),
      );
      return;
    }

    if (isAdmin && /^\/backup(@\w+)?\b/.test(msg.text ?? '')) {
      await reply('Делаю резервную копию базы…');
      const r = await runBackup(db, config, api, log, [msg.chat.id]);
      if (r.sent === 0) await reply('Не получилось отправить файл копии. Копия сохранена на сервере.');
      return;
    }

    if (msg.photo && isAdmin) {
      await reply('Фото накладных пока не распознаю. Пришлите PDF-файл или внесите позиции вручную в разделе «Поступления».', keyboard(receiptsButton));
      return;
    }

    if (isAdmin) {
      await reply(
        'Чтобы оформить поступление, перешлите сюда накладную поставщика в формате PDF — я распознаю позиции и подготовлю черновик.\n' +
          'Резервная копия базы приходит сюда каждую ночь; сделать её сейчас — команда /backup.',
        keyboard(shopButton, receiptsButton),
      );
    } else {
      await reply(`Здравствуйте! Это бот магазина ${escapeHtml(config.shopName)}. Каталог и заказ — по кнопке ниже.`, keyboard(shopButton));
    }
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'Ошибка обработки сообщения боту');
    await reply('Что-то пошло не так при обработке. Попробуйте ещё раз или внесите поступление вручную.', keyboard(receiptsButton)).catch(() => {});
  }
}

export async function telegramWebhookRoutes(app: FastifyInstance, ctx: AppContext, api: TelegramApi | null) {
  const { config } = ctx;
  const seen: number[] = [];

  app.post('/api/telegram/webhook', async (req, reply) => {
    if (!api || !config.botToken) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Не найдено' } });
    const got = Buffer.from(String(req.headers['x-telegram-bot-api-secret-token'] ?? ''));
    const want = Buffer.from(webhookSecret(config.botToken));
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Неверный секрет' } });
    }
    const update = req.body as TgUpdate;
    if (!update || typeof update.update_id !== 'number') return { ok: true };
    // Telegram повторяет доставку, если ответ задержался: одно обновление обрабатываем один раз.
    if (seen.includes(update.update_id)) return { ok: true };
    seen.push(update.update_id);
    if (seen.length > 500) seen.shift();
    await handleUpdate(ctx, api, update, req.log);
    return { ok: true };
  });
}

/** Регистрирует вебхук бота при запуске. Без https APP_URL — пропускаем. */
export async function registerWebhook(config: AppConfig, api: TelegramApi, log: FastifyBaseLogger): Promise<void> {
  const base = appBase(config);
  if (!config.botToken || !base || !config.telegramWebhook) return;
  try {
    await api.call('setWebhook', {
      url: `${base}/api/telegram/webhook`,
      secret_token: webhookSecret(config.botToken),
      allowed_updates: ['message'],
      max_connections: 5,
    });
    log.info('Вебхук Telegram-бота зарегистрирован: бот принимает накладные от администраторов');
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'Не удалось зарегистрировать вебхук Telegram-бота');
  }
}
