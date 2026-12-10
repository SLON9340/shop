import type { FastifyBaseLogger } from 'fastify';
import { formatRub } from '../money.js';

export interface Notifier {
  send(text: string, orderId?: number): Promise<void>;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Уведомления владельцу через Bot API sendMessage.
 * Если TELEGRAM_BOT_TOKEN или OWNER_CHAT_ID не заданы — сообщение только пишется в лог (заглушка).
 * Ошибка отправки не ломает оформление заказа: заказ уже сохранён в БД.
 */
export function createTelegramNotifier(
  botToken: string | null,
  chatId: string | null,
  log: FastifyBaseLogger,
): Notifier {
  if (!botToken || !chatId) {
    return {
      async send(text) {
        log.info({ notification: text }, 'Уведомление не отправлено: не заданы TELEGRAM_BOT_TOKEN/OWNER_CHAT_ID');
      },
    };
  }
  return {
    async send(text, orderId) {
      try {
        const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            ...(orderId && {reply_markup:{inline_keyboard:[[{text:'Взять заказ',callback_data:'claim:'+orderId}]]}}),
            text,
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          // Токен в лог не пишем.
          log.warn({ status: res.status, body: (await res.text()).slice(0, 500) }, 'Telegram sendMessage вернул ошибку');
        }
      } catch (err) {
        log.warn({ err: (err as Error).message }, 'Не удалось отправить уведомление в Telegram');
      }
    },
  };
}

export interface OrderNotification {
  id: number;
  customerName: string;
  contact: string;
  deliveryMethod: 'pickup' | 'delivery';
  deliveryAddress: string | null;
  comment: string;
  totalKopecks: number;
  telegramUsername: string | null;
  telegramId: number | null;
  items: { title: string; quantity: number; unitPriceKopecks: number }[];
}

export function formatOrderMessage(o: OrderNotification): string {
  const lines = [
    `🆕 <b>Новый заказ №${o.id}</b>`,
    '',
    ...o.items.map((i) => `• ${escapeHtml(i.title)} × ${i.quantity} — ${formatRub(i.unitPriceKopecks * i.quantity)}`),
    '',
    `<b>Итого:</b> ${formatRub(o.totalKopecks)}`,
    `<b>Имя:</b> ${escapeHtml(o.customerName)}`,
    `<b>Контакт:</b> ${escapeHtml(o.contact)}`,
  ];
  if (o.telegramUsername) lines.push(`<b>Telegram:</b> @${escapeHtml(o.telegramUsername)}`);
  else if (o.telegramId) lines.push(`<b>Telegram ID:</b> <a href="tg://user?id=${o.telegramId}">${o.telegramId}</a>`);
  lines.push(`<b>Получение:</b> ${o.deliveryMethod === 'pickup' ? 'самовывоз' : 'доставка'}`);
  if (o.deliveryAddress) lines.push(`<b>Адрес:</b> ${escapeHtml(o.deliveryAddress)}`);
  if (o.comment) lines.push(`<b>Комментарий:</b> ${escapeHtml(o.comment)}`);
  lines.push('', 'Статус: новый — требуется подтверждение продавца.', 'Покупателю предложено написать вам в личные сообщения для оплаты.');
  return lines.join('\n');
}
