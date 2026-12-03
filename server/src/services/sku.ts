import { z } from 'zod';
import type { DB } from '../db.js';
import { HttpError } from '../errors.js';

export const skuSchema = z.string().trim().toUpperCase().max(64)
  .regex(/^[\p{L}\p{N}._/-]*$/u, 'В артикуле допустимы буквы, цифры, точка, дефис, подчёркивание и косая черта');

export function setProductSku(db: DB, id: number, input: string | null | undefined) {
  if (input == null) return;
  const sku = skuSchema.parse(input) || 'OG-' + id;
  if (/^OG-\d+$/.test(sku) && sku !== 'OG-' + id) {
    throw new HttpError(409, 'RESERVED_SKU', 'Артикулы вида OG-число присваиваются автоматически');
  }
  if (db.prepare('SELECT 1 FROM products WHERE sku=? AND id<>?').get(sku, id)) {
    throw new HttpError(409, 'DUPLICATE_SKU', 'Артикул ' + sku + ' уже занят другим товаром');
  }
  db.prepare('UPDATE products SET sku=? WHERE id=?').run(sku, id);
}
