import type { DB } from '../db.js';
import { quoteDiscount } from './promotions.js';
import { escapeLike, normalizeSearch } from '../db.js';
import { HttpError } from '../errors.js';

export const ORDER_STATUSES = ['new', 'confirmed', 'ready', 'shipped', 'completed', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Допустимые переходы статусов. Из «завершён» и «отменён» перейти нельзя. */
export const STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  new: ['confirmed', 'cancelled'],
  confirmed: ['ready', 'shipped', 'cancelled'],
  ready: ['completed', 'cancelled'],
  shipped: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

export interface CartItemInput {
  productId: number;
  quantity: number;
}

export interface CartLine {
  productId: number;
  title: string;
  requested: number;
  available: number;
  unitPriceKopecks: number;
  imageUrl: string | null;
  problem: null | 'NOT_AVAILABLE' | 'INSUFFICIENT_STOCK';
}

export interface CartCheck {
  promotion: ReturnType<typeof quoteDiscount>;
  ok: boolean;
  lines: CartLine[];
  totalKopecks: number;
}

/** Объединяет повторяющиеся позиции, чтобы нельзя было обойти проверку остатка дублями. */
export function mergeItems(items: CartItemInput[]): CartItemInput[] {
  const map = new Map<number, number>();
  for (const i of items) map.set(i.productId, (map.get(i.productId) ?? 0) + i.quantity);
  return [...map.entries()].map(([productId, quantity]) => ({ productId, quantity }));
}

interface StockRow {
  id: number;
  title: string;
  price_kopecks: number;
  stock: number;
  image_url: string | null;
}

/** Проверка корзины без изменения данных (для экрана корзины). */
export function checkCart(db: DB, items: CartItemInput[], code = '', userId: number | null = null): CartCheck {
  const stmt = db.prepare(
    'SELECT id, title, price_kopecks, stock, image_url FROM products WHERE id = ? AND deleted_at IS NULL AND is_active = 1',
  );
  const lines: CartLine[] = mergeItems(items).map(({ productId, quantity }) => {
    const p = stmt.get(productId) as StockRow | undefined;
    if (!p) {
      return {
        productId,
        title: 'Товар недоступен',
        requested: quantity,
        available: 0,
        unitPriceKopecks: 0,
        imageUrl: null,
        problem: 'NOT_AVAILABLE',
      };
    }
    return {
      productId,
      title: p.title,
      requested: quantity,
      available: p.stock,
      unitPriceKopecks: p.price_kopecks,
      imageUrl: p.image_url,
      problem: p.stock <= 0 ? 'NOT_AVAILABLE' : p.stock < quantity ? 'INSUFFICIENT_STOCK' : null,
    };
  });
  const remaining = new Map<number, number>();
  const components = db.prepare('SELECT p.id,p.stock,b.quantity FROM bundle_parts b JOIN products p ON p.id=b.part_id WHERE bundle_id=?');
  for (const line of lines) {
    if (line.problem) continue;
    const parts = components.all(line.productId) as {id:number;stock:number;quantity:number}[];
    if (!parts.length) parts.push({id:line.productId,stock:line.available,quantity:1});
    for (const p of parts) {
      const available=remaining.get(p.id) ?? p.stock;
      line.available=Math.min(line.available,Math.floor(available/p.quantity));
    }
    if (line.available<line.requested) line.problem='INSUFFICIENT_STOCK';
    else for (const p of parts) remaining.set(p.id,(remaining.get(p.id) ?? p.stock)-p.quantity*line.requested);
  }
  const totalKopecks = lines
    .filter((l) => l.problem === null)
    .reduce((sum, l) => sum + l.unitPriceKopecks * l.requested, 0);
  const promotion = quoteDiscount(db, lines, totalKopecks, code, userId);
  return { ok: lines.length > 0 && lines.every((l) => l.problem === null), lines, promotion, totalKopecks: totalKopecks - promotion.discount };
}

export interface CreateOrderInput {
  promoCode?: string;
  clientRequestId: string;
  items: CartItemInput[];
  customerName: string;
  contact: string;
  deliveryMethod: 'pickup' | 'delivery';
  deliveryAddress: string | null;
  comment: string;
  /** Сумма, которую видел покупатель. Если цена изменилась — заказ не создаётся. */
  expectedTotalKopecks?: number;
  /** Присылать покупателю сообщения бота о статусе заказа. */
  notifyCustomer?: boolean;
}

export interface OrderItemDto {
  productId: number;
  title: string;
  unitPriceKopecks: number;
  quantity: number;
}

export interface OrderDto {
  discount?: {title:string; subtotal:number; discount:number};
  id: number;
  status: OrderStatus;
  customerName: string;
  contact: string;
  deliveryMethod: 'pickup' | 'delivery';
  deliveryAddress: string | null;
  comment: string;
  totalKopecks: number;
  createdAt: string;
  updatedAt: string;
  items: OrderItemDto[];
  telegram: { id: number; username: string | null } | null;
  notifyCustomer: boolean;
  history?: { fromStatus: OrderStatus | null; toStatus: OrderStatus; changedBy: string; note: string; createdAt: string }[];
}

export function upsertTelegramUser(db: DB, telegramId: number, username: string | null): number {
  const row = db
    .prepare(
      `INSERT INTO users (telegram_id, username) VALUES (?, ?)
       ON CONFLICT (telegram_id) DO UPDATE SET username = excluded.username,
         last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       RETURNING id`,
    )
    .get(telegramId, username) as { id: number };
  return row.id;
}

/**
 * Создание заказа. Проверка и списание остатков выполняются в одной транзакции BEGIN IMMEDIATE:
 * SQLite берёт блокировку записи в начале транзакции, поэтому два одновременных заказа последнего
 * экземпляра выполняются строго последовательно, и второй увидит уже уменьшенный остаток.
 * Дополнительно списание делается условным UPDATE ... WHERE stock >= ? (остаток не может уйти в минус,
 * это же гарантирует CHECK (stock >= 0) в схеме).
 */
export function createOrder(db: DB, input: CreateOrderInput, userId: number | null): { order: OrderDto; created: boolean } {
  const run = db.transaction((): { order: OrderDto; created: boolean } => {
    const existing = db
      .prepare('SELECT id, user_id FROM orders WHERE client_request_id = ?')
      .get(input.clientRequestId) as { id: number; user_id: number | null } | undefined;
    if (existing) {
      if (existing.user_id !== userId) {
        throw new HttpError(409, 'DUPLICATE_REQUEST', 'Повторный запрос. Обновите страницу и попробуйте снова.');
      }
      return { order: getOrder(db, existing.id)!, created: false };
    }

    const items = mergeItems(input.items);
    if (items.length === 0) throw new HttpError(400, 'EMPTY_CART', 'Корзина пуста');

    const check = checkCart(db, items, input.promoCode, userId);
    if (!check.ok) {
      throw new HttpError(409, 'STOCK_CONFLICT', 'Некоторых товаров нет в нужном количестве', { lines: check.lines });
    }
    if (input.expectedTotalKopecks !== undefined && input.expectedTotalKopecks !== check.totalKopecks) {
      throw new HttpError(409, 'PRICE_CHANGED', 'Цены изменились. Проверьте корзину ещё раз.', { lines: check.lines });
    }

    const decrement = db.prepare(
      `UPDATE products SET stock = stock - ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ? AND stock >= ? AND is_active = 1 AND deleted_at IS NULL`,
    );
    for (const line of check.lines) {
      const parts = db.prepare('SELECT part_id, quantity FROM bundle_parts WHERE bundle_id=?').all(line.productId) as {part_id:number;quantity:number}[];
      if (parts.length) {
        for (const part of parts) {
          const count = part.quantity * line.requested;
          if (!decrement.run(count,part.part_id,count).changes) throw new HttpError(409,'STOCK_CONFLICT','Недостаточно компонентов комплекта');
        }
        continue;
      }
      const res = decrement.run(line.requested, line.productId, line.requested);
      if (res.changes !== 1) {
        // Исключение откатывает всю транзакцию, включая уже сделанные списания.
        throw new HttpError(409, 'STOCK_CONFLICT', 'Товар только что закончился', { lines: checkCart(db, items).lines });
      }
    }

    const orderId = Number(
      db
        .prepare(
          `INSERT INTO orders (user_id, client_request_id, customer_name, contact, delivery_method, delivery_address,
             comment, total_kopecks, notify_customer)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          userId,
          input.clientRequestId,
          input.customerName,
          input.contact,
          input.deliveryMethod,
          input.deliveryMethod === 'delivery' ? input.deliveryAddress : null,
          input.comment,
          check.totalKopecks,
          input.notifyCustomer === false ? 0 : 1,
        ).lastInsertRowid,
    );
    if (check.promotion.discount) {
      db.prepare('INSERT INTO order_discounts(order_id,promotion_id,subtotal,discount,title) VALUES(?,?,?,?,?)')
        .run(orderId,check.promotion.id,check.totalKopecks+check.promotion.discount,check.promotion.discount,check.promotion.title);
    }
    const insertItem = db.prepare(
      `INSERT INTO order_items (order_id, product_id, title_snapshot, unit_price_kopecks, quantity) VALUES (?, ?, ?, ?, ?)`,
    );
    for (const line of check.lines) {
      insertItem.run(orderId, line.productId, line.title, line.unitPriceKopecks, line.requested);
    }
    db.prepare(
      `INSERT INTO order_status_history (order_id, from_status, to_status, changed_by) VALUES (?, NULL, 'new', 'customer')`,
    ).run(orderId);
    return { order: getOrder(db, orderId)!, created: true };
  });
  return run.immediate();
}

interface OrderRow {
  id: number;
  status: OrderStatus;
  customer_name: string;
  contact: string;
  delivery_method: 'pickup' | 'delivery';
  delivery_address: string | null;
  comment: string;
  total_kopecks: number;
  created_at: string;
  updated_at: string;
  telegram_id: number | null;
  username: string | null;
  notify_customer: number;
}

const ORDER_SELECT = `SELECT o.id, o.status, o.customer_name, o.contact, o.delivery_method, o.delivery_address, o.comment,
  o.total_kopecks, o.created_at, o.updated_at, o.notify_customer, u.telegram_id, u.username
  FROM orders o LEFT JOIN users u ON u.id = o.user_id`;

function loadItems(db: DB, orderId: number): OrderItemDto[] {
  return (
    db
      .prepare(
        'SELECT product_id, title_snapshot, unit_price_kopecks, quantity FROM order_items WHERE order_id = ? ORDER BY id',
      )
      .all(orderId) as { product_id: number; title_snapshot: string; unit_price_kopecks: number; quantity: number }[]
  ).map((i) => ({
    productId: i.product_id,
    title: i.title_snapshot,
    unitPriceKopecks: i.unit_price_kopecks,
    quantity: i.quantity,
  }));
}

function toOrderDto(db: DB, r: OrderRow, withHistory: boolean): OrderDto {
  const dto: OrderDto = {
    id: r.id,
    status: r.status,
    customerName: r.customer_name,
    contact: r.contact,
    deliveryMethod: r.delivery_method,
    deliveryAddress: r.delivery_address,
    comment: r.comment,
    totalKopecks: r.total_kopecks,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    items: loadItems(db, r.id),
    telegram: r.telegram_id !== null ? { id: r.telegram_id, username: r.username } : null,
    notifyCustomer: r.notify_customer === 1,
  };
  const discount = db.prepare('SELECT title,subtotal,discount FROM order_discounts WHERE order_id=?').get(r.id) as OrderDto['discount'];
  if (discount) dto.discount=discount;
  if (withHistory) {
    dto.history = (
      db
        .prepare(
          'SELECT from_status, to_status, changed_by, note, created_at FROM order_status_history WHERE order_id = ? ORDER BY id',
        )
        .all(r.id) as { from_status: OrderStatus | null; to_status: OrderStatus; changed_by: string; note: string; created_at: string }[]
    ).map((h) => ({
      fromStatus: h.from_status,
      toStatus: h.to_status,
      changedBy: h.changed_by,
      note: h.note,
      createdAt: h.created_at,
    }));
  }
  return dto;
}

export function getOrder(db: DB, id: number, withHistory = false): OrderDto | null {
  const row = db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(id) as OrderRow | undefined;
  return row ? toOrderDto(db, row, withHistory) : null;
}

export function listOrdersForUser(db: DB, userId: number): OrderDto[] {
  const rows = db.prepare(`${ORDER_SELECT} WHERE o.user_id = ? ORDER BY o.id DESC LIMIT 50`).all(userId) as OrderRow[];
  return rows.map((r) => toOrderDto(db, r, false));
}

export interface OrderFilter {
  status?: OrderStatus;
  q?: string;
  limit: number;
  offset: number;
}

export function listOrders(db: DB, f: OrderFilter): { orders: OrderDto[]; total: number } {
  const where: string[] = ['1 = 1'];
  const args: (string | number)[] = [];
  if (f.status) {
    where.push('o.status = ?');
    args.push(f.status);
  }
  if (f.q) {
    const q = f.q.replace(/^[№#]\s*/, '').trim();
    const like = `%${escapeLike(normalizeSearch(q))}%`;
    const parts = [`lower(o.contact) LIKE ? ESCAPE '\\'`, `lower(u.username) LIKE ? ESCAPE '\\'`];
    args.push(like, like);
    // lower() в SQLite не работает с кириллицей, поэтому имя ищем по точному вхождению с учётом регистра
    parts.push(`o.customer_name LIKE ? ESCAPE '\\'`);
    args.push(`%${escapeLike(q)}%`);
    if (/^\d+$/.test(q)) {
      parts.push('o.id = ?');
      args.push(Number(q));
    }
    where.push(`(${parts.join(' OR ')})`);
  }
  const whereSql = where.join(' AND ');
  const total = (
    db.prepare(`SELECT COUNT(*) AS c FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE ${whereSql}`).get(...args) as {
      c: number;
    }
  ).c;
  const rows = db
    .prepare(`${ORDER_SELECT} WHERE ${whereSql} ORDER BY o.id DESC LIMIT ? OFFSET ?`)
    .all(...args, f.limit, f.offset) as OrderRow[];
  return { orders: rows.map((r) => toOrderDto(db, r, false)), total };
}

/**
 * Смена статуса заказа. При отмене зарезервированный остаток возвращается на склад ровно один раз
 * (флаг stock_returned), всё — в одной транзакции.
 */
export function changeOrderStatus(db: DB, orderId: number, to: OrderStatus, changedBy: string, note = ''): OrderDto {
  const run = db.transaction(() => {
    const row = db.prepare('SELECT status, stock_returned FROM orders WHERE id = ?').get(orderId) as
      | { status: OrderStatus; stock_returned: number }
      | undefined;
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'Заказ не найден');
    if (row.status === to) return getOrder(db, orderId, true)!;
    if (!STATUS_TRANSITIONS[row.status].includes(to)) {
      throw new HttpError(409, 'BAD_TRANSITION', `Нельзя перевести заказ из статуса «${row.status}» в «${to}»`);
    }
    if (to === 'cancelled' && row.stock_returned === 0) {
      const restore = db.prepare(
        `UPDATE products SET stock = stock + ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
      );
      for (const item of loadItems(db, orderId)) {
        const parts = db.prepare('SELECT part_id,quantity FROM bundle_parts WHERE bundle_id=?').all(item.productId) as {part_id:number;quantity:number}[];
        if (!parts.length) restore.run(item.quantity,item.productId);
        for (const part of parts) restore.run(part.quantity*item.quantity,part.part_id);
      }
      db.prepare('UPDATE orders SET stock_returned = 1 WHERE id = ?').run(orderId);
    }
    db.prepare(`UPDATE orders SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).run(
      to,
      orderId,
    );
    db.prepare(
      'INSERT INTO order_status_history (order_id, from_status, to_status, changed_by, note) VALUES (?, ?, ?, ?, ?)',
    ).run(orderId, row.status, to, changedBy, note);
    return getOrder(db, orderId, true)!;
  });
  return run.immediate();
}
