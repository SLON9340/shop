import { deliverOrderAlert } from '../telegram/orderAlerts.js';
import { z } from 'zod';
import { promotionSchema, activity } from '../services/promotions.js';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import { checkAdminPassword, createAdminSession, RateLimiter, requireAdmin } from '../auth.js';
import { HttpError } from '../errors.js';
import {
  applyReceipt,
  createManualReceipt,
  importReceipt,
  deleteDraftReceipt,
  getReceipt,
  listReceipts,
  receiptFilePath,
  saveReceipt,
} from '../services/receipts.js';
import { MAX_BATCH_BYTES, MAX_RECEIPT_BYTES, MAX_RECEIPT_FILES, type InvoiceFile } from '../services/invoiceImport.js';
import { notifyCustomer } from '../telegram/customerNotify.js';
import { changeOrderStatus, getOrder, listOrders, STATUS_TRANSITIONS } from '../services/orders.js';
import {
  createProduct,
  deleteProduct,
  getAdminProduct,
  listAdminProducts,
  listGenres,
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
  receiptSaveSchema,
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
  app.get('/api/admin/activity', async req => {
    admin(req);
    const {actor,offset,date,query} = z.object({actor:z.string().max(80).default(''),offset:z.coerce.number().int().nonnegative().default(0),date:z.string().max(10).default(''),query:z.string().max(100).default('')}).parse(req.query);
    const entries = db.prepare(`SELECT * FROM (
      SELECT at,actor,action,detail FROM admin_activity
      UNION ALL SELECT created_at,changed_by,'Статус заказа', '#' || order_id || ' · ' || from_status || ' → ' || to_status || ' ' || note FROM order_status_history WHERE from_status IS NOT NULL

      UNION ALL SELECT applied_at,applied_by,'Проведено поступление','#' || id FROM supplier_receipts WHERE applied_at IS NOT NULL
    ) WHERE (?='' OR actor=?) AND (?='' OR date(at,'+3 hours')=?) AND (?='' OR instr(action || ' ' || detail,?)>0) ORDER BY at DESC LIMIT 50 OFFSET ?`).all(actor,actor,date,date,query,query,offset);
    return {entries};
  });
  app.get('/api/admin/promotions',async req => {admin(req); return {offers:db.prepare('SELECT p.*, t.sku FROM promotions p LEFT JOIN products t ON t.id=p.product_id ORDER BY p.id DESC').all()};});
  app.post('/api/admin/promotions',async req => {
    const actor=admin(req), p=promotionSchema.parse(req.body);
    return db.transaction(()=>{
      if(p.code && db.prepare('SELECT 1 FROM promotions WHERE code=?').get(p.code)) throw new HttpError(409,'DUPLICATE','Такой промокод уже существует');
      if (p.sku) {
        const product = db.prepare('SELECT id FROM products WHERE sku=? AND deleted_at IS NULL').get(p.sku) as { id: number } | undefined;
        if (!product) throw new HttpError(400, 'PRODUCT', 'Товар с артикулом ' + p.sku + ' не найден');
        if (p.product_id && p.product_id !== product.id) throw new HttpError(400, 'PRODUCT', 'Артикул и ID относятся к разным товарам');
        p.product_id = product.id;
      }
      if(p.product_id && !getAdminProduct(db,p.product_id)) throw new HttpError(400,'PRODUCT','Товар не найден');
      const id=Number(db.prepare(`INSERT INTO promotions(title,code,kind,amount,expires,minimum,max_uses,per_user,product_id,category,system)
        VALUES(@title,@code,@kind,@amount,@expires,@minimum,@max_uses,@per_user,@product_id,@category,@system)`).run(p).lastInsertRowid);
      activity(db,actor,'Создана акция','#'+id+' · '+p.title);
      return {id};
    }).immediate();
  });
  app.post('/api/admin/promotions/:id/stop',async req=>{
    const actor=admin(req), {id}=idParamSchema.parse(req.params);
    db.transaction(()=>{if(db.prepare('UPDATE promotions SET enabled=0 WHERE id=? AND enabled=1').run(id).changes) activity(db,actor,'Остановлена акция','#'+id);})();
    return {ok:true};
  });
  function productChange<T>(req:FastifyRequest,id:number,action:string,change:()=>T) {
    return db.transaction(()=>{
      const before=getAdminProduct(db,id);
      const result=change();
      const after=getAdminProduct(db,id);
      const detail=before && after ? Object.keys(after).filter(k=>k!=='updatedAt' && JSON.stringify(before[k as keyof typeof before])!==JSON.stringify(after[k as keyof typeof after])).map(k=>{
        if(k==='priceKopecks') return 'Цена: '+before.priceKopecks/100+' → '+after.priceKopecks/100+' ₽';
        if(k==='stock') return 'Остаток: '+before.stock+' → '+after.stock;
        return k;
      }).join(', ') : '';
      activity(db,admin(req),action,'#'+id+' '+(before?.title ?? '')+' '+detail);
      return result;
    }).immediate();
  }

  app.get('/api/admin/session', async (req) => ({ ok: true, actor: admin(req), passwordLoginEnabled: Boolean(config.adminPassword) }));

  app.get('/api/admin/summary', async (req) => {
    admin(req);
    const counts = db.prepare('SELECT status, COUNT(*) AS c FROM orders GROUP BY status').all() as { status: string; c: number }[];
    return {
      lowStockThreshold: config.lowStockThreshold,
      lowStock: listAdminProducts(db, { lowStockMax: config.lowStockThreshold }),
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
      products: listAdminProducts(db, {
        q: q.q || undefined,
        platform: q.platform, generation: q.generation, productType: q.productType,
        clearance: q.clearance,
        lowStockMax: q.lowStock ? config.lowStockThreshold : undefined,
      }),
    };
  });

  app.get('/api/admin/products/:id', async (req) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    const product = getAdminProduct(db, id);
    if (!product) throw new HttpError(404, 'NOT_FOUND', 'Товар не найден');
    return { product };
  });

  app.post('/api/admin/products', async (req, reply) => {
    admin(req);
    const input = productInputSchema.parse(req.body);
    reply.code(201);
    return db.transaction(()=>{const product=createProduct(db,input); activity(db,admin(req),'Создан товар','#'+product.id+' '+product.title); return {product};})();
  });

  app.put('/api/admin/products/:id', async (req) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    const input = productInputSchema.parse(req.body);
    return { product: productChange(req,id,'Изменён товар',()=>updateProduct(db,id,input)) };
  });

  app.patch('/api/admin/products/:id', async (req) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    return { product: productChange(req,id,'Изменён товар',()=>patchProduct(db,id,productPatchSchema.parse(req.body))) };
  });

  app.delete('/api/admin/products/:id', async (req) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    const res = productChange(req,id,'Удалён товар',()=>deleteProduct(db,id));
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

  app.post('/api/admin/orders/:id/group-alert', async req=>{
    admin(req);
    const {id}=idParamSchema.parse(req.params);
    if (!getOrder(db,id)) throw new HttpError(404,'ORDER','Заказ не найден');
    db.prepare('INSERT OR IGNORE INTO order_alerts(order_id) VALUES(?)').run(id);
    await deliverOrderAlert(ctx,id,req.log);
    const row=db.prepare('SELECT sent FROM order_alerts WHERE order_id=?').get(id) as {sent:number};
    return {sent:Boolean(row.sent)};
  });
  app.post('/api/admin/orders/:id/status', async (req) => {
    const actor = admin(req);
    const { id } = idParamSchema.parse(req.params);
    const { status, note } = statusChangeSchema.parse(req.body);
    const order = changeOrderStatus(db, id, status, actor, note);
    void notifyCustomer(ctx.telegram, config, order, order.status, req.log);
    return { order, allowedTransitions: STATUS_TRANSITIONS[order.status] };
  });

  // ---------------------------------------------------------------- поступления от поставщиков

  app.get('/api/admin/receipts', async (req) => {
    admin(req);
    return { receipts: listReceipts(db) };
  });

  app.post('/api/admin/receipts', async (req, reply) => {
    const actor = admin(req);
    reply.code(201);
    return { receipt: getReceipt(db, createManualReceipt(db, actor)) };
  });

  app.post('/api/admin/receipts/upload', async (req, reply) => {
    const actor = admin(req);
    const files: InvoiceFile[] = [];
    let total = 0;
    for await (const file of req.files({ limits: { files: MAX_RECEIPT_FILES, fileSize: MAX_RECEIPT_BYTES, fields: 0 } })) {
      const bytes = await file.toBuffer();
      total += bytes.length;
      if (total > MAX_BATCH_BYTES) throw new HttpError(413, 'BATCH_LIMIT', 'Общий размер файлов превышает 30 МБ.');
      files.push({ bytes, filename: file.filename || null });
    }
    const { mode } = z.object({ mode: z.enum(['invoice', 'cover', 'stack']).optional() }).parse(req.query);
    const created = await importReceipt(db, config.receiptsDir, files, config, { source: 'upload', actor, mode });
    reply.code(created.duplicate ? 200 : 201);
    return { result: created };
  });

  app.get('/api/admin/receipts/:id', async (req) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    const receipt = getReceipt(db, id);
    if (!receipt) throw new HttpError(404, 'NOT_FOUND', 'Поступление не найдено');
    return { receipt };
  });

  app.put('/api/admin/receipts/:id', { bodyLimit: 2 * 1024 * 1024 }, async (req) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    const { items, ...header } = receiptSaveSchema.parse(req.body);
    return db.transaction(()=>{const receipt=saveReceipt(db,id,header,items); activity(db,admin(req),'Изменён черновик','#'+id); return {receipt};})();
  });

  app.post('/api/admin/receipts/:id/apply', async (req) => {
    const actor = admin(req);
    const { id } = idParamSchema.parse(req.params);
    const result = applyReceipt(db, id, actor);
    return { result, receipt: getReceipt(db, id) };
  });

  app.delete('/api/admin/receipts/:id', async (req) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    await deleteDraftReceipt(db, config.receiptsDir, id,admin(req));
    return { ok: true };
  });

  app.get('/api/admin/receipts/:id/file', async (req, reply) => {
    admin(req);
    const { id } = idParamSchema.parse(req.params);
    const f = receiptFilePath(db, config.receiptsDir, id);
    if (!f) throw new HttpError(404, 'NOT_FOUND', 'Файл не найден');
    const buf = await fs.readFile(f.path).catch(() => {
      throw new HttpError(404, 'NOT_FOUND', 'Файл не найден');
    });
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="receipt-${id}.pdf"; filename*=UTF-8''${encodeURIComponent(f.filename)}`)
      .header('Cache-Control', 'no-store')
      .send(buf);
  });
}
