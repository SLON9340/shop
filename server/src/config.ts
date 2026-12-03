import path from 'node:path';

/**
 * Конфигурация читается только из переменных окружения.
 * Секреты (токен бота, пароль администратора, ключ сессий) никогда не попадают во фронтенд.
 */
export interface AppConfig {
  port: number;
  host: string;
  /** Путь к файлу SQLite. DATABASE_URL вида file:./data/shop.db или просто путь. */
  databasePath: string;
  uploadDir: string;
  /** Каталог для PDF-накладных. Не раздаётся наружу. По умолчанию — рядом с UPLOAD_DIR. */
  receiptsDir: string;
  visionApiKey: string | null;
  visionFolderId: string | null;
  /** Каталог собранного фронтенда (web/dist). Если не существует — статика не раздаётся. */
  webDistDir: string | null;
  appUrl: string | null;

  botToken: string | null;
  /** Chat ID, куда бот шлёт уведомления о заказах (обычно Telegram ID владельца). */
  ownerChatId: string | null;
  /** Принимать сообщения боту (накладные от администраторов, /start) через вебхук. Нужны TELEGRAM_BOT_TOKEN и https APP_URL. */
  telegramWebhook: boolean;
  /** Telegram ID администраторов (через запятую). */
  adminTelegramIds: Set<number>;
  /** Резервный вход в админку из обычного браузера. Пусто — вход по паролю отключён. */
  adminPassword: string | null;
  sessionSecret: string | null;

  initDataMaxAgeSec: number;
  /** Разрешить заказы без Telegram (из обычного браузера). */
  allowAnonymousOrders: boolean;
  lowStockThreshold: number;
  /** Сколько дней товар показывается с бейджем «Новое поступление». */
  newArrivalDays: number;

  /** Ежедневная резервная копия базы: включена ли, в котором часу (по Москве), кому отправлять, сколько хранить. */
  backupEnabled: boolean;
  backupHourMsk: number;
  backupChatIds: number[];
  backupsDir: string;
  backupKeep: number;

  shopName: string;
  shopDescription: string;
  /** Username главного администратора без @: связь с продавцом и оплата заказа. */
  sellerUsername: string;

  trustProxy: boolean;
  logLevel: string;
}

export const DEFAULT_SHOP_NAME = 'OPENGAMER';
export const DEFAULT_SELLER_USERNAME = 'Opengamer555';

function str(env: NodeJS.ProcessEnv, key: string): string | null {
  const v = env[key]?.trim();
  return v ? v : null;
}

function int(env: NodeJS.ProcessEnv, key: string, def: number): number {
  const v = str(env, key);
  if (v === null) return def;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new Error(`Переменная ${key} должна быть целым числом`);
  return n;
}

function bool(env: NodeJS.ProcessEnv, key: string, def: boolean): boolean {
  const v = str(env, key);
  if (v === null) return def;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

export function parseDatabasePath(url: string): string {
  if (url === ':memory:') return url;
  return url.startsWith('file:') ? url.slice('file:'.length) : url;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const adminIds = (str(env, 'ADMIN_TELEGRAM_IDS') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const n = Number(s);
      if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`Некорректный ID в ADMIN_TELEGRAM_IDS: ${s}`);
      return n;
    });

  const adminPassword = str(env, 'ADMIN_PASSWORD');
  const sessionSecret = str(env, 'SESSION_SECRET');
  if (adminPassword) {
    if (adminPassword.length < 12) throw new Error('ADMIN_PASSWORD должен быть не короче 12 символов');
    if (!sessionSecret || sessionSecret.length < 32) {
      throw new Error('Для входа по паролю задайте SESSION_SECRET длиной не менее 32 символов');
    }
  }

  // Главный администратор: в его личные сообщения покупатель переходит для оплаты заказа.
  const sellerUsername = (str(env, 'SELLER_TELEGRAM_USERNAME') ?? DEFAULT_SELLER_USERNAME).replace(/^@/, '');
  if (!/^[A-Za-z0-9_]{4,32}$/.test(sellerUsername)) {
    throw new Error('SELLER_TELEGRAM_USERNAME должен быть корректным username Telegram');
  }

  const backupHourMsk = int(env, 'BACKUP_HOUR_MSK', 4);
  if (backupHourMsk < 0 || backupHourMsk > 23) throw new Error('BACKUP_HOUR_MSK — час от 0 до 23');
  const backupChatIds = (str(env, 'BACKUP_CHAT_IDS') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const n = Number(s);
      if (!Number.isSafeInteger(n)) throw new Error(`Некорректный ID в BACKUP_CHAT_IDS: ${s}`);
      return n;
    });

  const uploadDir = path.resolve(str(env, 'UPLOAD_DIR') ?? './data/uploads');
  const webDist = str(env, 'WEB_DIST_DIR') ?? path.resolve(process.cwd(), '../web/dist');

  return {
    port: int(env, 'PORT', 3000),
    host: str(env, 'HOST') ?? '0.0.0.0',
    databasePath: parseDatabasePath(str(env, 'DATABASE_URL') ?? 'file:./data/shop.db'),
    uploadDir,
    receiptsDir: path.resolve(str(env, 'RECEIPTS_DIR') ?? path.join(path.dirname(uploadDir), 'receipts')),
    visionApiKey: str(env, 'YANDEX_VISION_API_KEY'),
    visionFolderId: str(env, 'YANDEX_FOLDER_ID'),
    webDistDir: webDist,
    appUrl: str(env, 'APP_URL'),
    botToken: str(env, 'TELEGRAM_BOT_TOKEN'),
    ownerChatId: str(env, 'OWNER_CHAT_ID'),
    telegramWebhook: bool(env, 'TELEGRAM_WEBHOOK', true),
    adminTelegramIds: new Set(adminIds),
    adminPassword,
    sessionSecret,
    initDataMaxAgeSec: int(env, 'INIT_DATA_MAX_AGE_SEC', 24 * 60 * 60),
    allowAnonymousOrders: bool(env, 'ALLOW_ANONYMOUS_ORDERS', true),
    lowStockThreshold: int(env, 'LOW_STOCK_THRESHOLD', 2),
    newArrivalDays: Math.max(1, int(env, 'NEW_ARRIVAL_DAYS', 14)),
    backupEnabled: bool(env, 'BACKUP_ENABLED', true),
    backupHourMsk,
    // По умолчанию копия приходит администраторам в личные сообщения (не в группу: в базе контакты покупателей).
    backupChatIds: backupChatIds.length ? backupChatIds : adminIds,
    backupsDir: path.resolve(str(env, 'BACKUPS_DIR') ?? path.join(path.dirname(uploadDir), 'backups')),
    backupKeep: Math.max(1, int(env, 'BACKUP_KEEP', 14)),
    shopName: str(env, 'SHOP_NAME') ?? DEFAULT_SHOP_NAME,
    shopDescription:
      str(env, 'SHOP_DESCRIPTION') ??
      'Игры, консоли и аксессуары для PS3, PS4, PS5 и Nintendo Switch 2. Аккаунты PSN и подписки PS Plus. Заказ подтверждает продавец.',
    sellerUsername,
    trustProxy: bool(env, 'TRUST_PROXY', false),
    logLevel: str(env, 'LOG_LEVEL') ?? 'info',
  };
}
