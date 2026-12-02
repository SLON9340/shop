import { z } from 'zod';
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

export const cartCheckSchema = z.object({ items: cartItemsSchema });

export const createOrderSchema = z
  .object({
    clientRequestId: z.string().uuid('Некорректный идентификатор запроса'),
    items: cartItemsSchema,
    customerName: text(2, 80),
    contact: text(3, 120),
    deliveryMethod: z.enum(['pickup', 'delivery']),
    deliveryAddress: text(0, 300).optional().nullable(),
    comment: text(0, 1000, true).optional().default(''),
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
  generation: z.enum(['PS4', 'PS5']).optional(),
  genreId: id.optional(),
  inStock: boolish.optional(),
  minPrice: z.coerce.number().int().min(0).max(MAX_KOPECKS).optional(),
  maxPrice: z.coerce.number().int().min(0).max(MAX_KOPECKS).optional(),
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

export const productInputSchema = z
  .object({
    title: text(1, 150),
    platform: z.enum(['playstation', 'switch']),
    generation: z.enum(['PS4', 'PS5']).nullable().optional(),
    genreName: text(0, 50).nullable().optional(),
    condition: z.enum(['new', 'used']),
    priceKopecks: z.number().int().min(0).max(MAX_KOPECKS),
    stock: z.number().int().min(0).max(100_000),
    description: text(0, 3000, true).optional().default(''),
    imageUrl: z.union([imageUrlSchema, z.literal(''), z.null()]).optional(),
    isActive: z.boolean().optional().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.platform === 'playstation' && !v.generation) {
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
});

export const adminProductQuerySchema = z.object({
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
