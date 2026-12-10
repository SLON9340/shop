import type { DB } from '../db.js';
import { escapeLike, normalizeSearch } from '../db.js';
import { HttpError } from '../errors.js';
import { setProductSku } from './sku.js';
import { smartSearch } from './search.js';

import type { ProductType } from './productTypes.js';

export type Platform = 'playstation' | 'switch';
export type Generation = 'PS3' | 'PS4' | 'PS5';
export type Condition = 'new' | 'used';

export interface ProductRow {
  sku: string;
  original_price_kopecks: number | null;
  console_details: string;
  product_type: ProductType;
  id: number;
  title: string;
  platform: Platform;
  generation: Generation | null;
  genre_id: number | null;
  genre_name: string | null;
  condition: Condition;
  price_kopecks: number;
  stock: number;
  description: string;
  image_url: string | null;
  is_active: number;
  is_demo: number;
  updated_at: string;
  purchase_price_kopecks: number | null;
  arrived_at: string | null;
  search_keywords: string;
}

/** Сколько дней товар считается «новым поступлением». */
export const DEFAULT_NEW_ARRIVAL_DAYS = 14;

export type ProductSort = 'default' | 'price_asc' | 'price_desc' | 'new';

function newCutoff(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

type ConsoleDetails = { model:string; storage:string; kit:string; defects:string; warranty:string; photos:string[] };
export interface ProductDto {
  sku: string;
  originalPriceKopecks?: number;
  consoleDetails?: Partial<ConsoleDetails>;
  productType: ProductType;
  id: number;
  title: string;
  platform: Platform;
  generation: Generation | null;
  genre: { id: number; name: string } | null;
  condition: Condition;
  priceKopecks: number;
  stock: number;
  description: string;
  imageUrl: string | null;
  isActive: boolean;
  isDemo: boolean;
  /** Недавно поступил (создан или пополнен) и есть в наличии. */
  isNew: boolean;
  updatedAt: string;
}

/** Для администраторов: дополнительно закупочная цена. Покупателям не отдаётся никогда. */
export interface AdminProductDto extends ProductDto {
  purchasePriceKopecks: number | null;
  searchKeywords: string;
  arrivedAt: string | null;
}

/** Публичное представление товара: только явно перечисленные поля, без закупочной цены. */
export function toProductDto(r: ProductRow, newDays = DEFAULT_NEW_ARRIVAL_DAYS): ProductDto {
  return {
    ...(r.original_price_kopecks != null && {originalPriceKopecks: r.original_price_kopecks}),
    ...((r.product_type === 'console' || r.original_price_kopecks != null) && {consoleDetails: JSON.parse(r.console_details)}),
    productType: r.product_type,
    id: r.id,
    sku: r.sku,
    title: r.title,
    platform: r.platform,
    generation: r.generation,
    genre: r.genre_id !== null && r.genre_name !== null ? { id: r.genre_id, name: r.genre_name } : null,
    condition: r.condition,
    priceKopecks: r.price_kopecks,
    stock: r.stock,
    description: r.description,
    imageUrl: r.image_url,
    isActive: r.is_active === 1,
    isDemo: r.is_demo === 1,
    isNew: r.stock > 0 && r.arrived_at !== null && r.arrived_at >= newCutoff(newDays),
    updatedAt: r.updated_at,
  };
}

export function toAdminProductDto(r: ProductRow, newDays = DEFAULT_NEW_ARRIVAL_DAYS): AdminProductDto {
  return {
    ...toProductDto(r, newDays),
    purchasePriceKopecks: r.purchase_price_kopecks,
    searchKeywords: r.search_keywords,
    arrivedAt: r.arrived_at,
  };
}

const SELECT = `SELECT p.original_price_kopecks, p.sku, p.console_details, p.product_type, p.id, p.title, p.platform, p.generation, p.genre_id, g.name AS genre_name, p.condition,
  p.price_kopecks, p.stock, p.description, p.image_url, p.is_active, p.is_demo, p.updated_at, p.purchase_price_kopecks,
  p.arrived_at, p.search_keywords
  FROM products p LEFT JOIN genres g ON g.id = p.genre_id`;

export interface ProductFilter {
  productType?: ProductType;
  q?: string;
  platform?: Platform;
  generation?: Generation;
  genreId?: number;
  inStock?: boolean;
  minPriceKopecks?: number;
  maxPriceKopecks?: number;
  includeInactive?: boolean;
  lowStockMax?: number;
  /** Только поступившие за последние newDays дней. */
  clearance?: boolean;
  newOnly?: boolean;
  newDays?: number;
  sort?: ProductSort;
}

const MAX_RESULTS = 500;

const ORDER_BY: Record<ProductSort, string> = {
  default: 'p.title COLLATE NOCASE',
  price_asc: 'p.price_kopecks ASC, p.title COLLATE NOCASE',
  price_desc: 'p.price_kopecks DESC, p.title COLLATE NOCASE',
  new: 'p.arrived_at IS NULL, p.arrived_at DESC, p.id DESC',
};

/** Тот же порядок, что ORDER_BY, — для результатов поиска (там сортируем в коде). */
function compareRows(sort: ProductSort): (a: ProductRow, b: ProductRow) => number {
  const byTitle = (a: ProductRow, b: ProductRow) => a.title.localeCompare(b.title, 'ru', { sensitivity: 'base' });
  return (a, b) => {
    const stock = Number(b.stock > 0) - Number(a.stock > 0);
    if (stock) return stock;
    if (sort === 'price_asc') return a.price_kopecks - b.price_kopecks || byTitle(a, b);
    if (sort === 'price_desc') return b.price_kopecks - a.price_kopecks || byTitle(a, b);
    if (sort === 'new') return (b.arrived_at ?? '').localeCompare(a.arrived_at ?? '') || b.id - a.id;
    return byTitle(a, b);
  };
}

function queryProducts(db: DB, f: ProductFilter): ProductRow[] {
  const where: string[] = ['p.deleted_at IS NULL'];
  const args: (string | number)[] = [];
  if (!f.includeInactive) where.push('p.is_active = 1 AND (p.stock>0 OR p.id NOT IN (SELECT bundle_id FROM bundle_parts))');
  if (f.platform) {
    where.push('p.platform = ?');
    args.push(f.platform);
  }
  if (f.generation) {
    where.push('p.generation = ?');
    args.push(f.generation);
  }
  if (f.productType) {
    where.push('p.product_type = ?');
    args.push(f.productType);
  }
  if (f.genreId) {
    where.push('p.genre_id = ?');
    args.push(f.genreId);
  }
  if (f.inStock) where.push('p.stock > 0');
  if (f.minPriceKopecks !== undefined) {
    where.push('p.price_kopecks >= ?');
    args.push(f.minPriceKopecks);
  }
  if (f.maxPriceKopecks !== undefined) {
    where.push('p.price_kopecks <= ?');
    args.push(f.maxPriceKopecks);
  }
  if (f.lowStockMax !== undefined) {
    where.push('p.stock <= ?');
    args.push(f.lowStockMax);
  }
  if (f.clearance) where.push('p.original_price_kopecks IS NOT NULL');
  if (f.newOnly) {
    where.push('p.arrived_at >= ?');
    args.push(newCutoff(f.newDays ?? DEFAULT_NEW_ARRIVAL_DAYS));
  }
  const sort = f.sort ?? 'default';
  const q = f.q?.trim();
  if (!q) {
    const sql = `${SELECT} WHERE ${where.join(' AND ')} ORDER BY (p.stock > 0) DESC, ${ORDER_BY[sort]} LIMIT ${MAX_RESULTS}`;
    return db.prepare(sql).all(...args) as ProductRow[];
  }
  // Поиск: отбор и ранжирование в коде (опечатки, транслит, раскладка). Каталог небольшой — это быстро.
  const rows = db.prepare(`${SELECT} WHERE ${where.join(' AND ')}`).all(...args) as ProductRow[];
  const platformWords = (r: ProductRow) => (r.platform === 'switch' ? 'Nintendo Switch 2' : `playstation ${r.generation ?? ''}`);
  const found = smartSearch(rows, q, (r) => [r.title, r.sku, r.search_keywords, r.genre_name ?? '', platformWords(r)]);
  const cmp = compareRows(sort);
  found.sort((a, b) => {
    if (sort === 'default') {
      const stock = Number(b.item.stock > 0) - Number(a.item.stock > 0);
      return stock || b.score - a.score || cmp(a.item, b.item);
    }
    return cmp(a.item, b.item) || b.score - a.score;
  });
  return found.slice(0, MAX_RESULTS).map((r) => r.item);
}

/** Каталог для покупателей. */
export function listProducts(db: DB, f: Omit<ProductFilter, 'includeInactive'>): ProductDto[] {
  return queryProducts(db, { ...f, includeInactive: false }).map((r) => toProductDto(r, f.newDays));
}

/** Список для админки (включая скрытые товары и закупочные цены). */
export function listAdminProducts(db: DB, f: ProductFilter): AdminProductDto[] {
  return queryProducts(db, { ...f, includeInactive: true }).map((r) => toAdminProductDto(r, f.newDays));
}

function getProductRow(db: DB, id: number, includeInactive: boolean): ProductRow | undefined {
  return db
    .prepare(`${SELECT} WHERE p.id = ? AND p.deleted_at IS NULL ${includeInactive ? '' : 'AND p.is_active = 1'}`)
    .get(id) as ProductRow | undefined;
}

export function getProduct(db: DB, id: number, newDays = DEFAULT_NEW_ARRIVAL_DAYS): ProductDto | null {
  const row = getProductRow(db, id, false);
  return row ? toProductDto(row, newDays) : null;
}

export function getAdminProduct(db: DB, id: number): AdminProductDto | null {
  const row = getProductRow(db, id, true);
  return row ? toAdminProductDto(row) : null;
}

export function listGenres(db: DB, onlyUsed: boolean): { id: number; name: string }[] {
  const sql = onlyUsed
    ? `SELECT DISTINCT g.id, g.name FROM genres g JOIN products p ON p.genre_id = g.id
       WHERE p.deleted_at IS NULL AND p.is_active = 1 ORDER BY g.name COLLATE NOCASE`
    : 'SELECT id, name FROM genres ORDER BY name COLLATE NOCASE';
  return db.prepare(sql).all() as { id: number; name: string }[];
}

export function upsertGenre(db: DB, name: string): number {
  const clean = name.trim();
  const existing = db.prepare('SELECT id FROM genres WHERE name = ? COLLATE NOCASE').get(clean) as
    | { id: number }
    | undefined;
  if (existing) return existing.id;
  return Number(db.prepare('INSERT INTO genres (name) VALUES (?)').run(clean).lastInsertRowid);
}

export interface ProductInput {
  sku?: string;
  originalPriceKopecks?: number | null;
  consoleDetails?: ConsoleDetails;
  productType?: ProductType;
  title: string;
  platform: Platform;
  generation: Generation | null;
  genreName: string | null;
  condition: Condition;
  priceKopecks: number;
  stock: number;
  description: string;
  imageUrl: string | null;
  isActive: boolean;
  isDemo?: boolean;
  /** undefined — не менять (при редактировании), null — не указана. */
  purchasePriceKopecks?: number | null;
  /** undefined — не менять (при редактировании). */
  searchKeywords?: string;
}

export function createProduct(db: DB, input: ProductInput): AdminProductDto {
  return db.transaction(() => {
    const genreId = input.genreName ? upsertGenre(db, input.genreName) : null;
    const info = db
      .prepare(
        `INSERT INTO products (original_price_kopecks, product_type, title, title_search, platform, generation, genre_id, condition, price_kopecks, stock,
           description, image_url, is_active, is_demo, purchase_price_kopecks, search_keywords, arrived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      )
      .run(
        input.originalPriceKopecks ?? null,
        input.productType ?? 'game',
        input.title,
        normalizeSearch(input.title),
        input.platform,
        input.platform === 'playstation' ? input.generation : null,
        genreId,
        input.condition,
        input.priceKopecks,
        input.stock,
        input.description,
        input.imageUrl,
        input.isActive ? 1 : 0,
        input.isDemo ? 1 : 0,
        input.purchasePriceKopecks ?? null,
        input.searchKeywords ?? '',
      );
    if (input.consoleDetails) db.prepare('UPDATE products SET console_details=? WHERE id=?').run(JSON.stringify(input.consoleDetails), info.lastInsertRowid);
    setProductSku(db, Number(info.lastInsertRowid), input.sku);
    return getAdminProduct(db, Number(info.lastInsertRowid))!;
  })();
}

export function updateProduct(db: DB, id: number, input: ProductInput): AdminProductDto {
  return db.transaction(() => {
    const genreId = input.genreName ? upsertGenre(db, input.genreName) : null;
    if (input.originalPriceKopecks === undefined) checkClearancePrice(db, id, input.priceKopecks);
    const info = db
      .prepare(
        `UPDATE products SET original_price_kopecks = CASE WHEN ? THEN ? ELSE original_price_kopecks END, product_type = COALESCE(?, product_type), title = ?, title_search = ?, platform = ?, generation = ?, genre_id = ?, condition = ?,
           price_kopecks = ?, stock = ?, description = ?, image_url = ?, is_active = ?,
           purchase_price_kopecks = CASE WHEN ? THEN ? ELSE purchase_price_kopecks END,
           search_keywords = COALESCE(?, search_keywords),
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND deleted_at IS NULL`,
      )
      .run(
        input.originalPriceKopecks !== undefined ? 1 : 0,
        input.originalPriceKopecks ?? null,
        input.productType ?? null,
        input.title,
        normalizeSearch(input.title),
        input.platform,
        input.platform === 'playstation' ? input.generation : null,
        genreId,
        input.condition,
        input.priceKopecks,
        input.stock,
        input.description,
        input.imageUrl,
        input.isActive ? 1 : 0,
        input.purchasePriceKopecks !== undefined ? 1 : 0,
        input.purchasePriceKopecks ?? null,
        input.searchKeywords ?? null,
        id,
      );
    if (info.changes === 0) throw new HttpError(404, 'NOT_FOUND', 'Товар не найден');
    if (input.consoleDetails) db.prepare('UPDATE products SET console_details=? WHERE id=?').run(JSON.stringify(input.consoleDetails), id);
    setProductSku(db, id, input.sku);
    return getAdminProduct(db, id)!;
  })();
}

function checkClearancePrice(db: DB, id: number, price: number) {
  if (db.prepare('SELECT 1 FROM products WHERE id=? AND original_price_kopecks <= ?').get(id, price)) {
    throw new HttpError(400, 'INVALID_PRICE', 'Цена продажи должна быть ниже цены до уценки');
  }
}

/** Быстрое изменение цены/остатка из списка товаров. */
export function patchProduct(
  db: DB,
  id: number,
  patch: { priceKopecks?: number; stock?: number; isActive?: boolean; purchasePriceKopecks?: number | null },
): AdminProductDto {
  const sets: string[] = [];
  const args: (number | null)[] = [];
  if (patch.priceKopecks !== undefined) {
    checkClearancePrice(db, id, patch.priceKopecks);
    sets.push('price_kopecks = ?');
    args.push(patch.priceKopecks);
  }
  if (patch.stock !== undefined) {
    sets.push('stock = ?');
    args.push(patch.stock);
  }
  if (patch.isActive !== undefined) {
    sets.push('is_active = ?');
    args.push(patch.isActive ? 1 : 0);
  }
  if (patch.purchasePriceKopecks !== undefined) {
    sets.push('purchase_price_kopecks = ?');
    args.push(patch.purchasePriceKopecks);
  }
  if (sets.length === 0) throw new HttpError(400, 'EMPTY_PATCH', 'Нет изменений');
  const info = db
    .prepare(
      `UPDATE products SET ${sets.join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .run(...args, id);
  if (info.changes === 0) throw new HttpError(404, 'NOT_FOUND', 'Товар не найден');
  return getAdminProduct(db, id)!;
}

/** Товар без заказов удаляется полностью, иначе — мягко (история заказов сохраняется). */
export function deleteProduct(db: DB, id: number): { mode: 'hard' | 'soft'; imageUrl: string | null } {
  return db.transaction(() => {
    const row = db.prepare('SELECT image_url FROM products WHERE id = ? AND deleted_at IS NULL').get(id) as
      | { image_url: string | null }
      | undefined;
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'Товар не найден');
    const used = db.prepare('SELECT 1 FROM bundle_parts WHERE part_id=?').get(id) || db.prepare('SELECT 1 FROM order_items WHERE product_id = ? UNION ALL SELECT 1 FROM promotions WHERE product_id = ? LIMIT 1').get(id,id);
    if (used) {
      db.prepare(
        `UPDATE products SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), is_active = 0 WHERE id = ?`,
      ).run(id);
      return { mode: 'soft' as const, imageUrl: null };
    }
    db.prepare('DELETE FROM products WHERE id = ?').run(id);
    return { mode: 'hard' as const, imageUrl: row.image_url };
  })();
}
