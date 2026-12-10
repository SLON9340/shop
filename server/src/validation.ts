import { z } from 'zod';
import { skuSchema } from './services/sku.js';
import { productTypes } from './services/productTypes.js';
import { ORDER_STATUSES } from './services/orders.js';

/** Убираем управляющие и «невидимые» символы (в т.ч. смену направления текста), схлопываем пробелы. */
export function cleanText(s: string, multiline = false): string {
  // eslint-disable-next-line no-control-regex
  let out = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g, '');
  out = out.replace(/\r\n?/g, '\n');
  out = multiline ? out.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n') : out.replace(/\s+/g, ' ');
  return out.trim();
}

const text = (min: number, max: number, multiline = false) =>
  z
    .string()
    .max(max * 2)
    .transform((s) => cleanText(s, multiline))
    .pipe(z.string().min(min).max(max));

const MAX_KOPECKS = 100_000_000_00; // 100 млн ₽ — защита от опечаток
const id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const cartItemsSchema = z
  .array(z.object({ productId: id, quantity: z.number().int().min(1).max(99) }))
  .min(1, 'Корзина пуста')
  .max(50);

const promoCode = z.string().trim().max(32).optional();
export const cartCheckSchema = z.object({ items: cartItemsSchema, promoCode });

export const createOrderSchema = z
  .object({
    promoCode,
    clientRequestId: z.string().uuid('Некорректный идентификатор запроса'),
    items: cartItemsSchema,
    customerName: text(2, 80),
    contact: text(3, 120),
    deliveryMethod: z.enum(['pickup', 'delivery']),
    deliveryAddress: text(0, 300).optional().nullable(),
    comment: text(0, 1000, true).optional().default(''),
    notifyStatus: z.boolean().optional().default(true),
    expectedTotalKopecks: z.number().int().min(0).max(MAX_KOPECKS).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.deliveryMethod === 'delivery' && (!v.deliveryAddress || v.deliveryAddress.length < 5)) {
      ctx.addIssue({ code: 'custom', path: ['deliveryAddress'], message: 'Укажите адрес доставки' });
    }
  });

const boolish = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');


export const productQuerySchema = z.object({
  q: text(0, 100).optional(),
  platform: z.enum(['playstation', 'switch']).optional(),
  generation: z.enum(['PS3', 'PS4', 'PS5']).optional(),
  genreId: id.optional(),
  productType: z.enum(productTypes).optional(),
  inStock: boolish.optional(),
  minPrice: z.coerce.number().int().min(0).max(MAX_KOPECKS).optional(),
  maxPrice: z.coerce.number().int().min(0).max(MAX_KOPECKS).optional(),
  clearance: boolish.optional(),
  newOnly: boolish.optional(),
  sort: z.enum(['default', 'price_asc', 'price_desc', 'new']).optional().catch(undefined),
});

export const idParamSchema = z.object({ id });

/** URL обложки: только https:// или путь к загруженному файлу /uploads/<имя>. */
export const imageUrlSchema = z
  .string()
  .trim()
  .max(1000)
  .refine((v) => {
    if (/^\/uploads\/[a-zA-Z0-9-]+\.(jpg|png|webp)$/.test(v)) return true;
    try {
      const u = new URL(v);
      return u.protocol === 'https:' && !u.username && !u.password;
    } catch {
      return false;
    }
  }, 'Укажите ссылку https:// или загрузите файл');

export const consoleDetailsSchema = z.object({
  model: text(0,100), storage: text(0,80), kit: text(0,400), defects: text(0,500), warranty: text(0,200),
  photos: z.array(imageUrlSchema).max(10),
});
export const productInputSchema = z
  .object({
    sku: skuSchema.optional(),
    title: text(1, 150),
    originalPriceKopecks: z.number().int().positive().max(MAX_KOPECKS).nullable().optional(),
    consoleDetails: consoleDetailsSchema.optional(),
    productType: z.enum(productTypes).optional(),
    platform: z.enum(['playstation', 'switch']),
    generation: z.enum(['PS3', 'PS4', 'PS5']).nullable().optional(),
    genreName: text(0, 50).nullable().optional(),
    condition: z.enum(['new', 'used']),
    priceKopecks: z.number().int().min(0).max(MAX_KOPECKS),
    stock: z.number().int().min(0).max(100_000),
    description: text(0, 3000, true).optional().default(''),
    imageUrl: z.union([imageUrlSchema, z.literal(''), z.null()]).optional(),
    isActive: z.boolean().optional().default(true),
    purchasePriceKopecks: z.number().int().min(0).max(MAX_KOPECKS).nullable().optional(),
    searchKeywords: text(0, 300).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.originalPriceKopecks != null) {
      if (v.originalPriceKopecks <= v.priceKopecks) ctx.addIssue({code:'custom', path:['originalPriceKopecks'], message:'Укажите цену выше цены продажи'});
      if (!v.consoleDetails?.defects) ctx.addIssue({code:'custom', path:['defects'], message:'Опишите причину уценки'});
    }
    if ((v.productType === 'psn' || v.productType === 'ps_plus') && v.platform !== 'playstation') {
      ctx.addIssue({ code: 'custom', path: ['platform'], message: 'Выберите PlayStation для этой услуги' });
    }
    if (v.platform === 'playstation' && !v.generation && (!v.productType || ['game', 'console'].includes(v.productType))) {
      ctx.addIssue({ code: 'custom', path: ['generation'], message: 'Укажите поколение PlayStation' });
    }
  })
  .transform((v) => ({
    ...v,
    generation: v.platform === 'playstation' ? (v.generation ?? null) : null,
    genreName: v.genreName ? v.genreName : null,
    imageUrl: v.imageUrl ? v.imageUrl : null,
  }));

export const productPatchSchema = z.object({
  priceKopecks: z.number().int().min(0).max(MAX_KOPECKS).optional(),
  stock: z.number().int().min(0).max(100_000).optional(),
  isActive: z.boolean().optional(),
  purchasePriceKopecks: z.number().int().min(0).max(MAX_KOPECKS).nullable().optional(),
});

export const adminProductQuerySchema = productQuerySchema.pick({ clearance: true, platform: true, generation: true, productType: true }).extend({
  q: text(0, 100).optional(),
  lowStock: boolish.optional(),
});

export const orderQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  q: text(0, 100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});

export const statusChangeSchema = z.object({
  status: z.enum(ORDER_STATUSES),
  note: text(0, 500, true).optional().default(''),
});

export const loginSchema = z.object({ password: z.string().min(1).max(200) });

const optionalImage = z.union([imageUrlSchema, z.literal(''), z.null()]).optional().transform((v) => (v ? v : null));

export const receiptItemSchema = z
  .object({
    sku: skuSchema.nullish().transform(sku => sku ?? undefined),
    title: text(1, 150),
    productType: z.enum(productTypes).optional(),
    sourceTitle: z.string().max(300).optional().default(''),
    rawText: z.string().max(1000).optional().default(''),
    quantity: z.number().int().min(1).max(100_000),
    unitCostKopecks: z.number().int().min(0).max(MAX_KOPECKS),
    action: z.enum(['add_stock', 'create', 'skip']),
    productId: id.nullable().optional().default(null),
    suggestedProductId: id.nullable().optional().default(null),
    matchKind: z.enum(['alias', 'exact', 'similar', 'none', 'manual']).optional().default('manual'),
    platform: z.enum(['playstation', 'switch']).nullable().optional().default(null),
    generation: z.enum(['PS3', 'PS4', 'PS5']).nullable().optional().default(null),
    condition: z.enum(['new', 'used']).optional().default('new'),
    genreName: text(0, 50).nullable().optional().transform((v) => (v ? v : null)),
    salePriceKopecks: z.number().int().min(0).max(MAX_KOPECKS).nullable().optional().default(null),
    imageUrl: optionalImage,
    publish: z.boolean().optional().default(true),
  })
  .transform((v) => ({
    ...v,
    generation: v.platform === 'playstation' ? v.generation : null,
    genreName: v.genreName ?? null,
  }));

export const receiptSaveSchema = z.object({
  supplierName: text(0, 150).optional().default(''),
  documentNumber: text(0, 60).optional().default(''),
  documentDate: text(0, 30).optional().default(''),
  note: text(0, 1000, true).optional().default(''),
  items: z.array(receiptItemSchema).max(300),
});
