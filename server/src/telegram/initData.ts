import crypto from 'node:crypto';

/**
 * Проверка Telegram Mini App initData по официальной схеме
 * (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app):
 *
 *   data_check_string = все поля, кроме `hash`, отсортированные по ключу, в виде key=value через '\n'
 *   secret_key        = HMAC_SHA256(key = "WebAppData", message = bot_token)
 *   hash              = hex(HMAC_SHA256(key = secret_key, message = data_check_string))
 *
 * Поле `signature` (Bot API 8.0+, для проверки третьими сторонами по Ed25519) остаётся в data_check_string —
 * из строки исключается только `hash`.
 */

export interface TelegramUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_bot?: boolean;
}

export interface ValidatedInitData {
  user: TelegramUser | null;
  authDate: Date;
  queryId: string | null;
  chatType: string | null;
  startParam: string | null;
}

export class InitDataError extends Error {
  constructor(
    message: string,
    public readonly code: 'MISSING' | 'BAD_HASH' | 'EXPIRED' | 'MALFORMED',
  ) {
    super(message);
  }
}

export function buildDataCheckString(params: URLSearchParams): string {
  const pairs: string[] = [];
  for (const [key, value] of params) {
    if (key === 'hash') continue;
    pairs.push(`${key}=${value}`);
  }
  return pairs.sort().join('\n');
}

export function computeInitDataHash(dataCheckString: string, botToken: string): string {
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  return crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
}

export function validateInitData(
  initData: string,
  botToken: string,
  options: { maxAgeSec: number; now?: Date } = { maxAgeSec: 86400 },
): ValidatedInitData {
  if (!initData) throw new InitDataError('initData отсутствует', 'MISSING');
  if (initData.length > 8192) throw new InitDataError('initData слишком длинные', 'MALFORMED');

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) throw new InitDataError('Нет подписи initData', 'MALFORMED');

  // Повторяющиеся ключи — признак подделки.
  const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length) throw new InitDataError('Повторяющиеся поля', 'MALFORMED');

  const expected = computeInitDataHash(buildDataCheckString(params), botToken);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(hash.toLowerCase(), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new InitDataError('Подпись initData не совпадает', 'BAD_HASH');
  }

  const authDateSec = Number(params.get('auth_date'));
  if (!Number.isFinite(authDateSec) || authDateSec <= 0) {
    throw new InitDataError('Нет auth_date', 'MALFORMED');
  }
  const nowSec = Math.floor((options.now ?? new Date()).getTime() / 1000);
  if (options.maxAgeSec > 0 && nowSec - authDateSec > options.maxAgeSec) {
    throw new InitDataError('initData устарели, перезапустите Mini App', 'EXPIRED');
  }

  let user: TelegramUser | null = null;
  const userRaw = params.get('user');
  if (userRaw) {
    try {
      const parsed = JSON.parse(userRaw) as TelegramUser;
      if (!Number.isSafeInteger(parsed.id) || parsed.id <= 0) throw new Error('bad id');
      user = parsed;
    } catch {
      throw new InitDataError('Некорректное поле user', 'MALFORMED');
    }
  }

  return {
    user,
    authDate: new Date(authDateSec * 1000),
    queryId: params.get('query_id'),
    chatType: params.get('chat_type'),
    startParam: params.get('start_param'),
  };
}

/** Утилита для тестов и локальной отладки: формирует подписанные initData. */
export function signInitData(fields: Record<string, string>, botToken: string): string {
  const params = new URLSearchParams(fields);
  params.set('hash', computeInitDataHash(buildDataCheckString(params), botToken));
  return params.toString();
}
