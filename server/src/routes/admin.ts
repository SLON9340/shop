import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import { checkAdminPassword, createAdminSession, RateLimiter, requireAdmin } from '../auth.js';
import { HttpError } from '../errors.js';
import { changeOrderStatus, getOrder, listOrders, STATUS_TRANSITIONS } from '../services/orders.js';
import {
  createProduct,
  deleteProduct,
  getProduct,
  listGenres,
  listProducts,
  patchProduct,
  updateProduct,
} from '../services/products.js';
import {
  adminProductQuerySchema,
  idParamSchema,
  loginSchema,
  orderQuerySchema,
  productInputSchema,
  productPatchSchema,
  statusChangeSchema,
} from '../validation.js';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/** Определяем тип по сигнатуре файла, а не по имени/заголовку от клиента. */
function detectImageType(buf: Buffer): 'jpg' | 'png' | 'webp' | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

export async function adminRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, config } = ctx;
  const loginLimiter = new RateLimiter(5, 15 * 60 * 1000);

  // Вход по паролю (резервный способ для обычного браузера).
  app.post('/api/admin/login', async (req) => {
    loginLimiter.check(`ip:${req.ip}`);
    if (!config.adminPassword) throw new HttpError(404, 'PASSWORD_LOGIN_DISABLED', 'Вход по паролю отключён');
    const { password } = loginSchema.parse(req.body);
    if (!checkAdminPassword(config, password)) throw new HttpError(401, 'BAD_PASSWORD', 'Неверный пароль');
    return createAdminSession(config);
  });

  // Все остальные /api/admin/* — только для администратора. Проверка на сервере в каждом запросе.
  const admin = (req: FastifyRequest) => requireAdmin(req, config);

  app.get('/api/admin/session', async (req) => ({ ok: true, actor: admin(req), passwordLoginEnabled: Boolean(config.adminPassword) }));

  app.get('/api/admin/summary', async (req) => {
    admin(req);
    const counts = db.prepare('SELECT status, COUNT(*) AS c FROM orders GROUP BY status').all() as { status: string; c: number }[];
    return {
      lowStockThreshold: config.lowStockThreshold,
      lowStock: listProducts(db, { includeInactive: true, lowStockMax: config.lowStockThreshold }),
      orderCounts: Object.fromEntries(counts.map((r) => [r.status, r.c])),
      notificationsEnabled: Boolean(config.botToken && config.ownerChatId),
    };
  });

  app.get('/api/admin/genres', async (req) => {
    admin(req);
    return { genres: listGenres(db, false) };
  });

  app.get('/api/admin/products', async (req) => {
    admin(req);
    const q = adminProductQuerySchema.parse(req.query);
    return {
      lowStockThreshold: config.lowStockThreshold,
      products: listProducts(db, {
        q: q.q || undefined,
        includeInactive: true,
        lowStockMax: q.lowStock ? config.lowStockThreshold : undefined,
      }),
    };
  });

  app.get('/api/admin/products/:id', async (req) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    const product = getProduct(db, id, true);
    if (!product) throw new HttpError(404, 'NOT_FOUND', 'Товар не найден');
    return { product };
  });

  app.post('/api/admin/products', async (req, reply) => {
    admin(req);
    const input = productInputSchema.parse(req.body);
    reply.code(201);
    return { product: createProduct(db, input) };
  });

  app.put('/api/admin/products/:id', async (req) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    const input = productInputSchema.parse(req.body);
    return { product: updateProduct(db, id, input) };
  });

  app.patch('/api/admin/products/:id', async (req) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    return { product: patchProduct(db, id, productPatchSchema.parse(req.body)) };
  });

  app.delete('/api/admin/products/:id', async (req) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    const res = deleteProduct(db, id);
    if (res.imageUrl?.startsWith('/uploads/')) {
      await fs.rm(path.join(config.uploadDir, path.basename(res.imageUrl)), { force: true });
    }
    return { ok: true, mode: res.mode };
  });

  app.post('/api/admin/uploads', async (req, reply) => {
    admin(req);
    const file = await req.file({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
    if (!file) throw new HttpError(400, 'NO_FILE', 'Файл не передан');
    const buf = await file.toBuffer().catch(() => {
      throw new HttpError(413, 'FILE_TOO_LARGE', 'Файл больше 5 МБ');
    });
    const ext = detectImageType(buf);
    if (!ext) throw new HttpError(415, 'BAD_IMAGE', 'Поддерживаются только JPEG, PNG и WebP');
    await fs.mkdir(config.uploadDir, { recursive: true });
    const name = `${crypto.randomUUID()}.${ext}`;
    await fs.writeFile(path.join(config.uploadDir, name), buf, { flag: 'wx' });
    reply.code(201);
    return { url: `/uploads/${name}` };
  });

  app.get('/api/admin/orders', async (req) => {
    admin(req);
    const q = orderQuerySchema.parse(req.query);
    return listOrders(db, { status: q.status, q: q.q || undefined, limit: q.limit, offset: q.offset });
  });

  app.get('/api/admin/orders/:id', async (req) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    const order = getOrder(db, id, true);
    if (!order) throw new HttpError(404, 'NOT_FOUND', 'Заказ не найден');
    return { order, allowedTransitions: STATUS_TRANSITIONS[order.status] };
  });

  app.post('/api/admin/orders/:id/status', async (req) => {
    const actor = admin(req);
    const { id } = idParamSchema.parse(req.params);
    const { status, note } = statusChangeSchema.parse(req.body);
    const order = changeOrderStatus(db, id, status, actor, note);
    return { order, allowedTransitions: STATUS_TRANSITIONS[order.status] };
  });
}
