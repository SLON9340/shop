import { formatRub } from './format';
import { openSellerChat } from './telegram';

/**
 * Оплата не подключена в приложении: покупатель переходит в личные сообщения
 * главного администратора (SELLER_TELEGRAM_USERNAME, по умолчанию @Opengamer555)
 * с готовым черновиком сообщения о заказе.
 */
export function paymentMessage(shopName: string, orderId: number, totalKopecks: number): string {
  return `Здравствуйте! Хочу оплатить заказ №${orderId} в ${shopName} на сумму ${formatRub(totalKopecks).replace(/\u00a0/g, " ")}.`;
}

export function openPaymentChat(sellerUsername: string, shopName: string, orderId: number, totalKopecks: number) {
  openSellerChat(sellerUsername, paymentMessage(shopName, orderId, totalKopecks));
}
