import type { Condition, OrderStatus, Product } from './types';

export const STATUS_LABEL: Record<OrderStatus, string> = {
  new: 'Новый',
  confirmed: 'Подтверждён',
  ready: 'Готов к выдаче',
  shipped: 'Отправлен',
  completed: 'Завершён',
  cancelled: 'Отменён',
};

/** Пояснение для покупателя. «Новый» ≠ «подтверждён»: подтверждает только продавец. */
export const STATUS_HINT: Record<OrderStatus, string> = {
  new: 'Ожидает подтверждения продавцом',
  confirmed: 'Продавец подтвердил заказ',
  ready: 'Можно забирать',
  shipped: 'Заказ передан в доставку',
  completed: 'Заказ выполнен',
  cancelled: 'Заказ отменён',
};

export const CONDITION_LABEL: Record<Condition, string> = { new: 'Новый', used: 'Б/у' };

export function platformLabel(p: Pick<Product, 'platform' | 'generation'>): string {
  return p.platform === 'switch' ? 'Nintendo Switch 2' : `PlayStation${p.generation ? ` · ${p.generation}` : ''}`;
}

export function shortPlatform(p: Pick<Product, 'platform' | 'generation'>): string {
  return p.platform === 'switch' ? 'Switch 2' : (p.generation ?? 'PS');
}
