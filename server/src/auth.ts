import crypto from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { AppConfig } from './config.js';
import { HttpError } from './errors.js';
import { InitDataError, validateInitData, type TelegramUser } from './telegram/initData.js';

/**
 * Авторизация:
 *  - покупатель в Telegram: заголовок `Authorization: tma <initData>`; подпись проверяется на сервере;
 *  - администратор в Telegram: то же, плюс Telegram ID должен быть в ADMIN_TELEGRAM_IDS;
 *  - администратор в обычном браузере (резервный вариант): вход по ADMIN_PASSWORD → подписанный
 *    HMAC-токен сессии в заголовке `X-Admin-Session`.
 * Секреты не покидают сервер. Клиентские флаги вида isAdmin не используются.
 */

export interface RequestAuth {
  telegramUser: TelegramUser | null;
}

export function getTelegramUser(request: FastifyRequest, config: AppConfig): TelegramUser | null {
  const header = request.headers.authorization;
  if (!header) return null;
  const [scheme, ...rest] = header.split(' ');
  if (scheme !== 'tma') return null;
  const initData = rest.join(' ');
  if (!config.botToken) {
    throw new HttpError(503, 'TELEGRAM_NOT_CONFIGURED', 'Сервер не настроен для работы с Telegram (нет TELEGRAM_BOT_TOKEN)');
  }
  try {
    const data = validateInitData(initData, config.botToken, { maxAgeSec: config.initDataMaxAgeSec });
    return data.user;
  } catch (e) {
    if (e instanceof InitDataError) {
      throw new HttpError(401, `INIT_DATA_${e.code}`, e.code === 'EXPIRED' ? e.message : 'Не удалось проверить данные Telegram');
    }
    throw e;
  }
}

const SESSION_TTL_SEC = 12 * 60 * 60;

export function createAdminSession(config: AppConfig, now = Date.now()): { token: string; expiresAt: string } {
  if (!config.sessionSecret) throw new HttpError(503, 'NOT_CONFIGURED', 'Вход по паролю не настроен');
  const exp = Math.floor(now / 1000) + SESSION_TTL_SEC;
  const payload = Buffer.from(JSON.stringify({ sub: 'admin', exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, expiresAt: new Date(exp * 1000).toISOString() };
}

export function verifyAdminSession(config: AppConfig, token: string, now = Date.now()): boolean {
  if (!config.sessionSecret || !config.adminPassword) return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expected = crypto.createHmac('sha256', config.sessionSecret).update(payload).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sub?: string; exp?: number };
    return data.sub === 'admin' && typeof data.exp === 'number' && data.exp * 1000 > now;
  } catch {
    return false;
  }
}

export function checkAdminPassword(config: AppConfig, password: string): boolean {
  if (!config.adminPassword) return false;
  // Сравниваем хэши фиксированной длины, чтобы не раскрывать длину пароля по времени ответа.
  const a = crypto.createHash('sha256').update(password).digest();
  const b = crypto.createHash('sha256').update(config.adminPassword).digest();
  return crypto.timingSafeEqual(a, b);
}

/** Возвращает идентификатор администратора для истории статусов или бросает 401/403. */
export function requireAdmin(request: FastifyRequest, config: AppConfig): string {
  const session = request.headers['x-admin-session'];
  if (typeof session === 'string' && session && verifyAdminSession(config, session)) return 'admin:password';

  const user = getTelegramUser(request, config);
  if (user && config.adminTelegramIds.has(user.id)) return `admin:tg:${user.id}`;
  if (user) throw new HttpError(403, 'FORBIDDEN', 'Нет доступа к панели администратора');
  throw new HttpError(401, 'UNAUTHORIZED', 'Требуется вход администратора');
}

/** Простейший ограничитель частоты запросов в памяти процесса (одна инстанция сервера). */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  check(key: string, now = Date.now()): void {
    const from = now - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > from);
    if (list.length >= this.limit) {
      throw new HttpError(429, 'TOO_MANY_REQUESTS', 'Слишком много запросов. Попробуйте чуть позже.');
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (!v.some((t) => t > from)) this.hits.delete(k);
    }
  }
}
