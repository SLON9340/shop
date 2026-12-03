import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { migrate, openDatabase } from './db.js';
import { seedDemoIfEmpty } from './seed.js';
import { startBackupScheduler } from './services/backup.js';
import { registerWebhook } from './telegram/bot.js';
import { createTelegramApi } from './telegram/botApi.js';

const config = loadConfig();
const db = openDatabase(config.databasePath);
const applied = migrate(db);
if (process.env.SEED_DEMO_DATA === 'true') seedDemoIfEmpty(db);

const app = await buildApp({ config, db });
if (applied.length) app.log.info(`Применены миграции: ${applied.join(', ')}`);
if (!config.botToken) app.log.warn('TELEGRAM_BOT_TOKEN не задан: initData не проверяются, вход через Telegram и уведомления отключены');
if (config.adminTelegramIds.size === 0 && !config.adminPassword) {
  app.log.warn('Не заданы ни ADMIN_TELEGRAM_IDS, ни ADMIN_PASSWORD — панель администратора недоступна');
}

const telegram = config.botToken ? createTelegramApi(config.botToken) : null;
const stopBackups = startBackupScheduler(db, config, telegram, app.log);

const shutdown = async () => {
  stopBackups();
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: config.host });
if (telegram) void registerWebhook(config, telegram, app.log);
