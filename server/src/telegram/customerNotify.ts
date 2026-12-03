import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from '../config.js';
import { formatRub } from '../money.js';
import type { OrderDto, OrderStatus } from '../services/orders.js';
import type { TelegramApi } from './botApi.js';
import { escapeHtml } from './notify.js';

/** Текст сообщения покупателю о статусе заказа. Внутренние заметки администратора сюда не попадают. */
export function customerStatusText(order: Pick<OrderDto, 'id' | 'totalKopecks' | 'deliveryMethod'>, status: OrderStatus, config: AppConfig): string {
  const n = `Заказ №${order.id}`;
  const seller = `@${escapeHtml(config.sellerUsername)}`;
  const shop = escapeHtml(config.shopName);
  switch (status) {
    case 'new':
      return `🧾 <b>${n}</b> принят — ${formatRub(order.totalKopecks)}.\nОн ждёт подтверждения продавца, мы напишем сюда, когда статус изменится.\nОплата — в личных сообщениях ${seller}.`;
    case 'confirmed':
      return `✅ <b>${n}</b> подтверждён продавцом.\nДля оплаты и деталей ${order.deliveryMethod === 'pickup' ? 'самовывоза' : 'доставки'} напишите ${seller}.`;
    case 'ready':
      return `📦 <b>${n}</b> готов к выдаче. Время и место уточните у ${seller}.`;
    case 'shipped':
      return `🚚 <b>${n}</b> передан в доставку.`;
    case 'completed':
      return `🎮 <b>${n}</b> выполнен. Спасибо за покупку в ${shop}!`;
    case 'cancelled':
      return `❌ <b>${n}</b> отменён. Если это ошибка или есть вопросы — напишите ${seller}.`;
  }
}

/**
 * Сообщение покупателю от бота. Только если заказ оформлен из Telegram и покупатель не отказался.
 * Если покупатель не разрешил боту писать (или заблокировал его), Telegram вернёт ошибку — это нормально.
 */
export async function notifyCustomer(
  api: TelegramApi | null,
  config: AppConfig,
  order: OrderDto,
  status: OrderStatus,
  log: FastifyBaseLogger,
): Promise<void> {
  if (!api || !order.telegram || !order.notifyCustomer) return;
  const base = config.appUrl?.startsWith('https://') ? config.appUrl.replace(/\/$/, '') : null;
  try {
    await api.call('sendMessage', {
      chat_id: order.telegram.id,
      text: customerStatusText(order, status, config),
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(base ? { reply_markup: { inline_keyboard: [[{ text: 'Мои заказы', web_app: { url: `${base}/orders` } }]] } } : {}),
    });
  } catch (err) {
    log.info({ orderId: order.id, err: (err as Error).message }, 'Не удалось отправить покупателю статус заказа');
  }
}
