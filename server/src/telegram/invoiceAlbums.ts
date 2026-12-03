import type { DB } from '../db.js';
import { HttpError } from '../errors.js';
import { MAX_RECEIPT_FILES } from '../services/invoiceImport.js';

export interface TelegramAttachment { file_id: string; filename: string | null }
interface AlbumOwner { chatId: number; adminId: number }

/** Возвращает true для первого принятого сообщения нового альбома. */
export function addAlbumPage(db: DB, owner: AlbumOwner, album: string, messageId: number, file: TelegramAttachment) {
  return db.transaction(() => {
    db.prepare('DELETE FROM telegram_invoice_pages WHERE received_at < unixepoch() - 604800').run();
    const key = [owner.chatId, owner.adminId, album];
    const inserted = db.prepare(
      'INSERT OR IGNORE INTO telegram_invoice_pages(chat_id, admin_id, album_id, message_id, file_id, filename) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(...key, messageId, file.file_id, file.filename);
    const { n } = db.prepare(
      'SELECT count(*) AS n FROM telegram_invoice_pages WHERE chat_id = ? AND admin_id = ? AND album_id = ?',
    ).get(...key) as { n: number };
    return inserted.changes > 0 && n === 1;
  }).immediate();
}

interface ReplyTarget { media_group_id?: string; text?: string }
export function albumAnswer(text: string, replyTo?: ReplyTarget) {
  const match = /^\/album(?:@\w+)?\s+(\d{1,2})$/i.exec(text);
  if (match) return { mode: 'invoice' as const, count: Number(match[1]), group: replyTo?.media_group_id, promptId: null };
  const prompt = /^Альбом №(\d+)\./.exec(replyTo?.text ?? '');
  const response = /^(?:(диск|стопка)\s+)?(\d{1,2})$/i.exec(text.trim().toLowerCase());
  if (prompt && response) return { mode: response[1] === 'диск' ? 'cover' as const : response[1] === 'стопка' ? 'stack' as const : 'invoice' as const, count: Number(response[2]), promptId: Number(prompt[1]), group: undefined };
  return null;
}

export function completeAlbum(db: DB, owner: AlbumOwner, answer: NonNullable<ReturnType<typeof albumAnswer>>) {
  const group = answer.group ?? (db.prepare(
    'SELECT album_id FROM telegram_invoice_pages WHERE chat_id = ? AND admin_id = ? AND message_id = ?',
  ).get(owner.chatId, owner.adminId, answer.promptId) as { album_id: string } | undefined)?.album_id;
  if (!group) throw new HttpError(400, 'ALBUM_UNKNOWN', 'Ответьте командой /album и числом страниц на фотографию нужного альбома.');
  const pages = db.prepare(
    `SELECT file_id, filename FROM telegram_invoice_pages WHERE chat_id = ? AND admin_id = ? AND album_id = ?
     AND received_at >= unixepoch() - 604800 ORDER BY message_id`,
  ).all(owner.chatId, owner.adminId, group) as TelegramAttachment[];
  if (answer.count < 2 || answer.count > MAX_RECEIPT_FILES || pages.length !== answer.count) {
    throw new HttpError(400, 'ALBUM_INCOMPLETE', `Получено страниц: ${pages.length}. Проверьте число страниц (от 2 до 10) и ответьте ещё раз на исходный запрос бота.`);
  }
  return pages;
}
