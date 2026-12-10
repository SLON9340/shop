import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import { getTelegramUser, RateLimiter } from '../auth.js';
import { HttpError } from '../errors.js';
import { checkCart, createOrder, listOrdersForUser, upsertTelegramUser } from '../services/orders.js';
import { catalogPrices } from '../services/promotions.js';
import { getProduct, listGenres, listProducts } from '../services/products.js';
import { notifyCustomer } from '../telegram/customerNotify.js';
import { formatOrderMessage } from '../telegram/notify.js';
import { cartCheckSchema, createOrderSchema, idParamSchema, productQuerySchema } from '../validation.js';

export async function publicRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, config, notifier, telegram } = ctx;
  const orderLimiter = new RateLimiter(10, 10 * 60 * 1000);

  /** Публичные настройки магазина. Секретов здесь нет. */
  app.get('/api/config', async () => ({
    shopName: config.shopName,
    shopDescription: config.shopDescription,
    sellerUsername: config.sellerUsername,
    currency: 'RUB',
    allowAnonymousOrders: config.allowAnonymousOrders,
    telegramEnabled: Boolean(config.botToken),
  }));

  /** Кто я. Флаг isAdmin нужен только для показа ссылки; доступ проверяется в каждом админском маршруте. */
  app.get('/api/me', async (req) => {
    const user = getTelegramUser(req, config);
    return {
      telegramUser: user ? { id: user.id, firstName: user.first_name ?? null } : null,
      isAdmin: user ? config.adminTelegramIds.has(user.id) : false,
    };
  });

  app.get('/api/genres', async () => ({ genres: listGenres(db, true) }));
  app.get('/api/promotions', async () => ({offers:db.prepare(`
    SELECT p.title,p.amount,p.kind,p.expires,p.minimum,p.category,p.system,t.title AS product,p.per_user
    FROM promotions p LEFT JOIN products t ON t.id=p.product_id
    WHERE p.code IS NULL AND p.enabled=1 AND julianday(p.expires)>julianday('now')
      AND (p.product_id IS NULL OR (t.is_active=1 AND t.deleted_at IS NULL))
      AND (p.max_uses IS NULL OR p.max_uses>(SELECT count(*) FROM order_discounts d WHERE d.promotion_id=p.id))
    ORDER BY p.expires`).all()}));

  function pricingUser(req: FastifyRequest) {
    const user = getTelegramUser(req, config);
    if (!user) return null;
    const row = db.prepare('SELECT id FROM users WHERE telegram_id=?').get(user.id) as { id: number } | undefined;
    // У нового Telegram-покупателя ещё нет использований акций.
    return row?.id ?? 0;
  }

  app.get('/api/products', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const q = productQuerySchema.parse(req.query);
    return {
      products: catalogPrices(db, listProducts(db, {
        q: q.q || undefined,
        platform: q.platform,
        generation: q.platform === 'switch' ? undefined : q.generation,
        genreId: q.genreId,
        productType: q.productType,
        inStock: q.inStock,
        minPriceKopecks: q.minPrice,
        maxPriceKopecks: q.maxPrice,
        newOnly: q.newOnly,
        sort: q.sort,
        newDays: config.newArrivalDays,
      }), pricingUser(req)),
    };
  });

  app.get('/api/products/:id', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = idParamSchema.parse(req.params);
    const product = getProduct(db, id, config.newArrivalDays);
    if (!product) throw new HttpError(404, 'NOT_FOUND', 'Товар не найден');
    const parts=db.prepare('SELECT p.title,p.price_kopecks AS price,b.quantity FROM bundle_parts b JOIN products p ON p.id=b.part_id WHERE bundle_id=? ORDER BY b.rowid').all(id);
    return { product: {...catalogPrices(db, [product], pricingUser(req))[0], parts} };
  });

  app.post('/api/cart/check', async (req) => {
    const { items, promoCode } = cartCheckSchema.parse(req.body);
    const user = getTelegramUser(req, config);
    return checkCart(db, items, promoCode, user ? upsertTelegramUser(db,user.id,user.username ?? null) : null);
  });

  app.post('/api/orders', async (req, reply) => {
    const user = getTelegramUser(req, config);
    if (!user && !config.allowAnonymousOrders) {
      throw new HttpError(401, 'TELEGRAM_REQUIRED', 'Откройте магазин в Telegram, чтобы оформить заказ');
    }
    orderLimiter.check(user ? `tg:${user.id}` : `ip:${req.ip}`);
    const input = createOrderSchema.parse(req.body);

    const userId = user ? upsertTelegramUser(db, user.id, user.username ?? null) : null;
    const { order, created } = createOrder(
      db,
      {
        clientRequestId: input.clientRequestId,
        items: input.items,
        customerName: input.customerName,
        contact: input.contact,
        deliveryMethod: input.deliveryMethod,
        deliveryAddress: input.deliveryAddress ?? null,
        comment: input.comment,
        promoCode: input.promoCode,
        expectedTotalKopecks: input.expectedTotalKopecks,
        notifyCustomer: input.notifyStatus,
      },
      userId,
    );

    if (created) {
      // Не ждём Telegram: заказ уже сохранён, уведомление — лучшее усилие.
      void notifier.send(
        formatOrderMessage(
          {
            id: order.id,
            customerName: order.customerName,
            contact: order.contact,
            deliveryMethod: order.deliveryMethod,
            deliveryAddress: order.deliveryAddress,
            comment: order.comment,
            totalKopecks: order.totalKopecks,
            telegramUsername: user?.username ?? null,
            telegramId: user?.id ?? null,
            items: order.items.map((i) => ({ title: i.title, quantity: i.quantity, unitPriceKopecks: i.unitPriceKopecks })),
          },
        ), order.id,
      );
      void notifyCustomer(telegram, config, order, 'new', req.log);
    }
    reply.code(created ? 201 : 200);
    return { order: publicOrder(order) };
  });

  /** Заказы текущего пользователя Telegram (по проверенному initData). */
  app.get('/api/orders/my', async (req) => {
    const user = getTelegramUser(req, config);
    if (!user) throw new HttpError(401, 'TELEGRAM_REQUIRED', 'Список заказов доступен только в Telegram');
    const row = db.prepare('SELECT id FROM users WHERE telegram_id = ?').get(user.id) as { id: number } | undefined;
    return { orders: row ? listOrdersForUser(db, row.id).map(publicOrder) : [] };
  });
}

/** Покупателю отдаём только то, что он сам ввёл, и статус. */
function publicOrder(o: ReturnType<typeof listOrdersForUser>[number]) {
  return {
    id: o.id,
    status: o.status,
    totalKopecks: o.totalKopecks,
    discount: o.discount,
    deliveryMethod: o.deliveryMethod,
    createdAt: o.createdAt,
    items: o.items,
  };
}
