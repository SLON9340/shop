import { retryOrderAlerts } from './telegram/orderAlerts.js';
import { storeExtras, notifyWatches } from './services/storeExtras.js';
import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import type { AppConfig } from './config.js';
import type { DB } from './db.js';
import { HttpError } from './errors.js';
import { adminRoutes } from './routes/admin.js';
import { publicRoutes } from './routes/public.js';
import { telegramWebhookRoutes } from './telegram/bot.js';
import { createTelegramApi, type TelegramApi } from './telegram/botApi.js';
import { createTelegramNotifier, type Notifier } from './telegram/notify.js';

export interface AppContext {
  config: AppConfig;
  db: DB;
  notifier: Notifier;
  /** Клиент Bot API; null, если TELEGRAM_BOT_TOKEN не задан. */
  telegram: TelegramApi | null;
}

export async function buildApp(opts: {
  config: AppConfig;
  db: DB;
  notifier?: Notifier;
  telegram?: TelegramApi | null;
  logger?: boolean;
}): Promise<FastifyInstance> {
  const { config, db } = opts;
  const app = Fastify({
    logger: opts.logger === false ? false : { level: config.logLevel, redact: ['req.headers.authorization', 'req.headers["x-admin-session"]'] },
    trustProxy: config.trustProxy,
    bodyLimit: 256 * 1024,
  });
  const notifier = opts.notifier ?? createTelegramNotifier(config.botToken, config.ownerChatId, app.log);
  const telegram = opts.telegram !== undefined ? opts.telegram : config.botToken ? createTelegramApi(config.botToken) : null;
  const ctx: AppContext = { config, db, notifier, telegram };

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    // Mini App открывается во фрейме клиента Telegram Web, поэтому frame-ancestors не ограничиваем.
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' https: data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'",
    );
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof ZodError) {
      const fields: Record<string, string> = {};
      for (const issue of err.issues) {
        const key = issue.path.join('.') || '_';
        fields[key] ??= issue.message;
      }
      return reply.code(400).send({ error: { code: 'VALIDATION', message: 'Проверьте введённые данные', details: { fields } } });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ error: { code: e.code ?? 'BAD_REQUEST', message: 'Некорректный запрос' } });
    }
    req.log.error({ err }, 'Необработанная ошибка');
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Внутренняя ошибка сервера' } });
  });

  let alerts: Promise<void> | undefined;
  const retry=()=>{
    if (!alerts) alerts=retryOrderAlerts(ctx,app.log).catch(err=>app.log.error({err},'Ошибка очереди уведомлений')).finally(()=>{alerts=undefined;});
  };
  const alertTimer=setInterval(retry,15000);
  alertTimer.unref();
  app.addHook('onReady',async()=>{retry();});
  app.addHook('onClose',async()=>{clearInterval(alertTimer);await alerts;});
  storeExtras(app,ctx);
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (!running && telegram) running = notifyWatches(ctx).catch(err => app.log.warn({err}, 'Проверка подписок')).finally(() => { running=undefined; });
  }, 60000);
  timer.unref();
  app.addHook('onClose',async()=>{clearInterval(timer);await running;});
  await app.register(multipart);

  app.get('/api/health', async () => {
    db.prepare('SELECT 1').get();
    return { ok: true };
  });

  await app.register(async (scope) => publicRoutes(scope, ctx));
  await app.register(async (scope) => adminRoutes(scope, ctx));
  await app.register(async (scope) => telegramWebhookRoutes(scope, ctx, telegram));

  fs.mkdirSync(config.uploadDir, { recursive: true });
  await app.register(fastifyStatic, {
    root: config.uploadDir,
    prefix: '/uploads/',
    decorateReply: false,
    index: false,
    maxAge: '7d',
    immutable: true,
  });

  const webDist = config.webDistDir && fs.existsSync(path.join(config.webDistDir, 'index.html')) ? config.webDistDir : null;
  if (webDist) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/', wildcard: false, index: false });
    // Ассеты Vite с хэшем в имени, всё остальное — SPA fallback на index.html.
    app.get('/assets/*', (req, reply) => reply.sendFile(req.url.replace(/^\/|\?.*$/g, ''), webDist, { maxAge: '365d', immutable: true }));
  }

  app.setNotFoundHandler((req, reply) => {
    const url = req.url.split('?')[0] ?? '';
    if (webDist && req.method === 'GET' && !url.startsWith('/api/') && !url.startsWith('/uploads/') && !url.startsWith('/assets/')) {
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html', webDist);
    }
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Не найдено' } });
  });

  return app;
}
