import type { DB } from '../db.js';
import { escapeLike, normalizeSearch } from '../db.js';
import { HttpError } from '../errors.js';

export type Platform = 'playstation' | 'switch';
export type Generation = 'PS4' | 'PS5';
export type Condition = 'new' | 'used';

export interface ProductRow {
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
}

export interface ProductDto {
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
  updatedAt: string;
}

/** Для администраторов: дополнительно закупочная цена. Покупателям не отдаётся никогда. */
export interface AdminProductDto extends ProductDto {
  purchasePriceKopecks: number | null;
}

/** Публичное представление товара: только явно перечисленные поля, без закупочной цены. */
export function toProductDto(r: ProductRow): ProductDto {
  return {
    id: r.id,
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
    updatedAt: r.updated_at,
  };
}

export function toAdminProductDto(r: ProductRow): AdminProductDto {
  return { ...toProductDto(r), purchasePriceKopecks: r.purchase_price_kopecks };
}

const SELECT = `SELECT p.id, p.title, p.platform, p.generation, p.genre_id, g.name AS genre_name, p.condition,
  p.price_kopecks, p.stock, p.description, p.image_url, p.is_active, p.is_demo, p.updated_at, p.purchase_price_kopecks
  FROM products p LEFT JOIN genres g ON g.id = p.genre_id`;

export interface ProductFilter {
  q?: string;
  platform?: Platform;
  generation?: Generation;
  genreId?: number;
  inStock?: boolean;
  minPriceKopecks?: number;
  maxPriceKopecks?: number;
  includeInactive?: boolean;
  lowStockMax?: number;
}

function queryProducts(db: DB, f: ProductFilter): ProductRow[] {
  const where: string[] = ['p.deleted_at IS NULL'];
  const args: (string | number)[] = [];
  if (!f.includeInactive) where.push('p.is_active = 1');
  if (f.q) {
    where.push(`p.title_search LIKE ? ESCAPE '\\'`);
    args.push(`%${escapeLike(normalizeSearch(f.q))}%`);
  }
  if (f.platform) {
    where.push('p.platform = ?');
    args.push(f.platform);
  }
  if (f.generation) {
    where.push('p.generation = ?');
    args.push(f.generation);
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
  const sql = `${SELECT} WHERE ${where.join(' AND ')} ORDER BY (p.stock > 0) DESC, p.title COLLATE NOCASE LIMIT 500`;
  return db.prepare(sql).all(...args) as ProductRow[];
}

/** Каталог для покупателей. */
export function listProducts(db: DB, f: Omit<ProductFilter, 'includeInactive'>): ProductDto[] {
  return queryProducts(db, { ...f, includeInactive: false }).map(toProductDto);
}

/** Список для админки (включая скрытые товары и закупочные цены). */
export function listAdminProducts(db: DB, f: ProductFilter): AdminProductDto[] {
  return queryProducts(db, { ...f, includeInactive: true }).map(toAdminProductDto);
}

function getProductRow(db: DB, id: number, includeInactive: boolean): ProductRow | undefined {
  return db
    .prepare(`${SELECT} WHERE p.id = ? AND p.deleted_at IS NULL ${includeInactive ? '' : 'AND p.is_active = 1'}`)
    .get(id) as ProductRow | undefined;
}

export function getProduct(db: DB, id: number): ProductDto | null {
  const row = getProductRow(db, id, false);
  return row ? toProductDto(row) : null;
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
}

export function createProduct(db: DB, input: ProductInput): AdminProductDto {
  return db.transaction(() => {
    const genreId = input.genreName ? upsertGenre(db, input.genreName) : null;
    const info = db
      .prepare(
        `INSERT INTO products (title, title_search, platform, generation, genre_id, condition, price_kopecks, stock,
           description, image_url, is_active, is_demo, purchase_price_kopecks)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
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
      );
    return getAdminProduct(db, Number(info.lastInsertRowid))!;
  })();
}

export function updateProduct(db: DB, id: number, input: ProductInput): AdminProductDto {
  return db.transaction(() => {
    const genreId = input.genreName ? upsertGenre(db, input.genreName) : null;
    const info = db
      .prepare(
        `UPDATE products SET title = ?, title_search = ?, platform = ?, generation = ?, genre_id = ?, condition = ?,
           price_kopecks = ?, stock = ?, description = ?, image_url = ?, is_active = ?,
           purchase_price_kopecks = CASE WHEN ? THEN ? ELSE purchase_price_kopecks END,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND deleted_at IS NULL`,
      )
      .run(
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
        id,
      );
    if (info.changes === 0) throw new HttpError(404, 'NOT_FOUND', 'Товар не найден');
    return getAdminProduct(db, id)!;
  })();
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
    const used = db.prepare('SELECT 1 FROM order_items WHERE product_id = ? LIMIT 1').get(id);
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
