import crypto from 'node:crypto';

/**
 * Минимальный клиент Bot API. Вынесен в интерфейс, чтобы в тестах подменять сеть.
 * Токен бота используется только на сервере и никогда не пишется в лог.
 */
export interface TelegramApi {
  call<T = unknown>(method: string, body: Record<string, unknown>): Promise<T>;
  downloadFile(filePath: string, maxBytes: number): Promise<Buffer>;
  sendDocument(chatId: number | string, file: Buffer, filename: string, caption: string): Promise<void>;
}

export class TelegramApiError extends Error {
  constructor(
    public readonly method: string,
    public readonly description: string,
  ) {
    super(`Telegram ${method}: ${description}`);
  }
}

export function createTelegramApi(botToken: string): TelegramApi {
  const base = `https://api.telegram.org/bot${botToken}`;
  return {
    async call<T>(method: string, body: Record<string, unknown>): Promise<T> {
      const res = await fetch(`${base}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
      if (!data?.ok) throw new TelegramApiError(method, data?.description ?? `HTTP ${res.status}`);
      return data.result as T;
    },
    async downloadFile(filePath: string, maxBytes: number): Promise<Buffer> {
      const res = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new TelegramApiError('downloadFile', `HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) throw new TelegramApiError('downloadFile', 'file too large');
      return buf;
    },
    async sendDocument(chatId, file, filename, caption) {
      const fd = new FormData();
      fd.append('chat_id', String(chatId));
      fd.append('caption', caption);
      fd.append('parse_mode', 'HTML');
      fd.append('document', new Blob([new Uint8Array(file)]), filename);
      const res = await fetch(`${base}/sendDocument`, { method: 'POST', body: fd, signal: AbortSignal.timeout(60_000) });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
      if (!data?.ok) throw new TelegramApiError('sendDocument', data?.description ?? `HTTP ${res.status}`);
    },
  };
}

/** Секрет вебхука выводится из токена: Telegram присылает его в заголовке X-Telegram-Bot-Api-Secret-Token. */
export function webhookSecret(botToken: string): string {
  return crypto.createHmac('sha256', 'telegram-webhook').update(botToken).digest('hex');
}
