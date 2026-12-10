import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DB } from '../db.js';
import { normalizeSearch } from '../db.js';
import { HttpError } from '../errors.js';
import type { ParsedInvoice } from './invoicePdf.js';
import type { PhotoMode } from './discPhotos.js';
import { inferProductType, type ProductType } from './productTypes.js';
import { corroboratesTitle, spineSerialAlias } from './discSpines.js';
import { checkBatch, readInvoice, type InvoiceFile } from './invoiceImport.js';
import type { VisionConfig } from './visionOcr.js';
import { setProductSku } from './sku.js';
import { createProduct, type Condition, type Generation, type Platform } from './products.js';

export type ReceiptAction = 'add_stock' | 'create' | 'skip';
export type MatchKind = 'alias' | 'exact' | 'similar' | 'none' | 'manual';

export interface ReceiptItemInput {
  sku?: string;
  productType?: ProductType;
  title: string;
  sourceTitle?: string;
  rawText?: string;
  quantity: number;
  unitCostKopecks: number;
  action: ReceiptAction;
  productId: number | null;
  suggestedProductId?: number | null;
  matchKind?: MatchKind;
  platform: Platform | null;
  generation: Generation | null;
  condition: Condition;
  genreName: string | null;
  salePriceKopecks: number | null;
  imageUrl: string | null;
  publish: boolean;
}

export interface ReceiptHeaderInput {
  supplierName: string;
  documentNumber: string;
  documentDate: string;
  note: string;
}

interface ReceiptRow {
  file_sha256: string | null;
  id: number;
  status: 'draft' | 'applied';
  source: 'upload' | 'telegram' | 'manual';
  supplier_name: string;
  document_number: string;
  document_date: string;
  document_total_kopecks: number | null;
  original_filename: string | null;
  file_name: string | null;
  parse_warnings: string;
  note: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  applied_at: string | null;
  applied_by: string | null;
}

interface ItemRow {
  sku: string | null;
  product_type: ProductType;
  id: number;
  position: number;
  raw_text: string;
  source_title: string;
  title: string;
  quantity: number;
  unit_cost_kopecks: number;
  action: ReceiptAction;
  product_id: number | null;
  suggested_product_id: number | null;
  match_kind: MatchKind;
  platform: Platform | null;
  generation: Generation | null;
  condition: Condition;
  genre_name: string | null;
  sale_price_kopecks: number | null;
  image_url: string | null;
  publish: number;
}

interface ProductBrief {
  sku: string;
  id: number;
  title: string;
  platform: Platform;
  generation: Generation | null;
  stock: number;
  priceKopecks: number;
  purchasePriceKopecks: number | null;
  imageUrl: string | null;
  isActive: boolean;
}

// ------------------------------------------------------------ сопоставление

const STOP_WORDS = new Set([
  'игра', 'игры', 'для', 'диск', 'картридж', 'русская', 'русские', 'русский', 'версия', 'субтитры', 'озвучка',
  'английская', 'язык', 'издание', 'edition', 'game', 'the', 'и', 'с', 'на', 'ps4', 'ps5', 'ps', 'playstation',
  'nintendo', 'switch', 'ns', 'nsw', 'new', 'новый', 'новая', 'rus', 'eng',
]);

/** Ключ для запоминания названия у поставщика. */
export function aliasKey(title: string): string {
  return normalizeSearch(title).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function tokens(title: string): Set<string> {
  const words = aliasKey(title)
    .replace(/\b(?:nintendo\s+)?switch\s*2\b/g, ' ')
    .replace(/playstation\s*([345])/g, 'ps$1')
    .split(' ')
    .filter((w) => w && !STOP_WORDS.has(w) && !/^ps\d$/.test(w));
  return new Set(words);
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

interface Candidate {
  condition: Condition;
  product_type: ProductType;
  id: number;
  title: string;
  platform: Platform;
  generation: Generation | null;
}

export function matchProduct(
  db: DB,
  title: string,
  platform: Platform | null,
  generation: Generation | null,
  products: Candidate[],
  productType: ProductType,
  condition: Condition,
): { productId: number | null; kind: MatchKind } {
  const alias = db
    .prepare(
      `SELECT a.product_id FROM product_aliases a JOIN products p ON p.id = a.product_id
       WHERE a.alias = ? AND p.deleted_at IS NULL AND p.original_price_kopecks IS NULL AND p.product_type = ? AND p.condition = ?
         AND (? IS NULL OR (p.platform = ? AND p.generation IS ?))`,
    )
    .get(aliasKey(title), productType, condition, platform, platform, generation) as { product_id: number } | undefined;
  if (alias) return { productId: alias.product_id, kind: 'alias' };

  const t = tokens(title);
  let best: { id: number; score: number } | null = null;
  for (const p of products) {
    if (p.product_type !== productType || p.condition !== condition) continue;
    if (platform && p.platform !== platform) continue;
    if (platform && p.generation !== generation) continue;
    const score = similarity(t, tokens(p.title));
    if (!best || score > best.score) best = { id: p.id, score };
  }
  if (best && best.score >= 0.999 && platform) return { productId: best.id, kind: 'exact' };
  if (best && best.score >= 0.5) return { productId: best.id, kind: 'similar' };
  return { productId: null, kind: 'none' };
}

function loadCandidates(db: DB): Candidate[] {
  return db
    .prepare('SELECT id, title, platform, generation, product_type, condition FROM products WHERE deleted_at IS NULL AND original_price_kopecks IS NULL')
    .all() as Candidate[];
}

// ------------------------------------------------------------ создание черновика

function insertItems(db: DB, receiptId: number, items: ReceiptItemInput[]) {
  const stmt = db.prepare(
    `INSERT INTO supplier_receipt_items (receipt_id, position, raw_text, source_title, title, quantity, unit_cost_kopecks,
       action, product_id, suggested_product_id, match_kind, platform, generation, condition, genre_name,
       sale_price_kopecks, image_url, publish, product_type, sku)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  items.forEach((i, idx) =>
    stmt.run(
      receiptId,
      idx + 1,
      i.rawText ?? '',
      i.sourceTitle ?? '',
      i.title,
      i.quantity,
      i.unitCostKopecks,
      i.action,
      i.productId,
      i.suggestedProductId ?? null,
      i.matchKind ?? 'manual',
      i.platform,
      i.platform === 'playstation' ? i.generation : null,
      i.condition,
      i.genreName,
      i.salePriceKopecks,
      i.imageUrl,
      i.publish ? 1 : 0,
      i.productType ?? 'game',
      i.sku || null,
    ),
  );
}

/** Превращает распознанную накладную в позиции черновика с подобранными товарами. */
export function itemsFromParsed(db: DB, parsed: ParsedInvoice, mode: PhotoMode = 'invoice'): ReceiptItemInput[] {
  const products = loadCandidates(db);
  return parsed.items.map((p) => {
    const productType = mode === 'invoice' ? inferProductType(p.title) : 'game';
    const platform = productType === 'psn' || productType === 'ps_plus' ? 'playstation' : p.platform;
    const serialKey = mode === 'stack' && spineSerialAlias(p.rawText);
    const previous = serialKey && db.prepare(
      `SELECT p.id, p.title FROM product_aliases a JOIN products p ON p.id = a.product_id
       WHERE a.alias = ? AND p.deleted_at IS NULL AND p.original_price_kopecks IS NULL AND p.product_type = 'game' AND p.platform = ? AND p.generation = ? AND p.condition = ?`,
    ).get(serialKey, p.platform, p.generation, p.condition) as { id: number; title: string } | undefined;
    const confirmed = previous && corroboratesTitle(p.title, previous.title) ? previous : undefined;
    const unknownSwitch = !platform && /\bswitch\b/i.test(p.title + ' ' + p.rawText);
    const m = unknownSwitch ? { productId: null, kind: 'none' as const }
      : confirmed ? { productId: confirmed.id, kind: 'alias' as const }
      : matchProduct(db, p.title, platform, p.generation, products, productType, p.condition);
    const sure = m.kind === 'alias' || m.kind === 'exact';
    return {
      title: confirmed ? confirmed.title : p.title,
      productType,
      sourceTitle: p.title,
      rawText: p.rawText,
      quantity: p.quantity,
      unitCostKopecks: p.unitCostKopecks,
      action: sure ? 'add_stock' : 'create',
      productId: sure ? m.productId : null,
      suggestedProductId: m.kind === 'similar' ? m.productId : null,
      matchKind: m.kind,
      platform,
      generation: p.generation,
      condition: p.condition,
      genreName: null,
      salePriceKopecks: null,
      imageUrl: null,
      publish: true,
    };
  });
}

export interface CreatedReceipt {
  id: number;
  duplicate: boolean;
  status: 'draft' | 'applied';
  itemsCount: number;
  restockCount: number;
  createCount: number;
  totalCostKopecks: number;
  warnings: string[];
}

function summarize(db: DB, id: number, duplicate: boolean): CreatedReceipt {
  const r = db.prepare('SELECT status, parse_warnings FROM supplier_receipts WHERE id = ?').get(id) as {
    status: 'draft' | 'applied';
    parse_warnings: string;
  };
  const s = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(action = 'add_stock'), 0) AS restock, COALESCE(SUM(action = 'create'), 0) AS created,
         COALESCE(SUM(quantity * unit_cost_kopecks), 0) AS total
       FROM supplier_receipt_items WHERE receipt_id = ?`,
    )
    .get(id) as { n: number; restock: number; created: number; total: number };
  return {
    id,
    duplicate,
    status: r.status,
    itemsCount: s.n,
    restockCount: s.restock,
    createCount: s.created,
    totalCostKopecks: s.total,
    warnings: JSON.parse(r.parse_warnings) as string[],
  };
}

/** Сохраняет оригинал и один черновик на весь комплект страниц. */
export async function importReceipt(
  db: DB,
  receiptsDir: string,
  files: InvoiceFile[],
  config: VisionConfig,
  opts: { source: 'upload' | 'telegram'; actor: string; mode?: import('./discPhotos.js').PhotoMode },
): Promise<CreatedReceipt> {
  checkBatch(files);
  const hashes = files.map(f => crypto.createHash('sha256').update(f.bytes).digest('hex'));
  // Для одного файла сохраняем прежний ключ дубликата, включая ранее загруженные PDF.
  const invoiceHash = hashes.length === 1 ? hashes[0]! : crypto.createHash('sha256').update(hashes.join(':')).digest('hex');
  const sha = opts.mode && opts.mode !== 'invoice' ? opts.mode + ':' + invoiceHash : invoiceHash;
  const lookup = () => db.prepare('SELECT id FROM supplier_receipts WHERE file_sha256 = ? ORDER BY id LIMIT 1').get(sha) as { id: number } | undefined;
  const existing = lookup();
  if (existing) return summarize(db, existing.id, true);

  const { parsed, pdf, filename } = await readInvoice(files, config, opts.mode);
  await fs.mkdir(receiptsDir, { recursive: true });
  const fileName = `${crypto.randomUUID()}.pdf`;
  const filePath = path.join(receiptsDir, fileName);
  const insert = db.transaction(() => {
    const raced = lookup();
    if (raced) return summarize(db, raced.id, true);
    const info = db
      .prepare(
        `INSERT INTO supplier_receipts (source, supplier_name, document_number, document_date, document_total_kopecks,
           original_filename, file_name, file_sha256, parse_warnings, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        opts.source,
        parsed.supplierName,
        parsed.documentNumber,
        parsed.documentDate,
        parsed.documentTotalKopecks,
        filename ? filename.slice(0, 200) : null,
        fileName,
        sha,
        JSON.stringify(parsed.warnings),
        opts.actor,
      );
    const rid = Number(info.lastInsertRowid);
    insertItems(db, rid, itemsFromParsed(db, parsed, opts.mode));
    return summarize(db, rid, false);
  });
  const handle = await fs.open(filePath, 'wx');
  let retained = false;
  try {
    try {
      await handle.writeFile(pdf);
    } finally {
      await handle.close();
    }
    const result = insert.immediate();
    retained = !result.duplicate;
    return result;
  } finally {
    if (!retained) await fs.rm(filePath, { force: true });
  }
}

export function createManualReceipt(db: DB, actor: string): number {
  return Number(
    db.prepare(`INSERT INTO supplier_receipts (source, created_by) VALUES ('manual', ?)`).run(actor).lastInsertRowid,
  );
}

// ------------------------------------------------------------ чтение

function productBrief(db: DB, id: number | null): ProductBrief | null {
  if (id === null) return null;
  const r = db
    .prepare(
      `SELECT id, sku, title, platform, generation, stock, price_kopecks, purchase_price_kopecks, image_url, is_active
       FROM products WHERE id = ? AND deleted_at IS NULL`,
    )
    .get(id) as
    | {
        id: number;
        sku: string;
        title: string;
        platform: Platform;
        generation: Generation | null;
        stock: number;
        price_kopecks: number;
        purchase_price_kopecks: number | null;
        image_url: string | null;
        is_active: number;
      }
    | undefined;
  if (!r) return null;
  return {
    id: r.id,
    title: r.title,
    sku: r.sku,
    platform: r.platform,
    generation: r.generation,
    stock: r.stock,
    priceKopecks: r.price_kopecks,
    purchasePriceKopecks: r.purchase_price_kopecks,
    imageUrl: r.image_url,
    isActive: r.is_active === 1,
  };
}

function toReceiptHeader(r: ReceiptRow) {
  return {
    id: r.id,
    status: r.status,
    source: r.source,
    supplierName: r.supplier_name,
    documentNumber: r.document_number,
    documentDate: r.document_date,
    documentTotalKopecks: r.document_total_kopecks,
    originalFilename: r.original_filename,
    hasFile: Boolean(r.file_name),
    warnings: JSON.parse(r.parse_warnings) as string[],
    note: r.note,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    appliedAt: r.applied_at,
    appliedBy: r.applied_by,
  };
}

function isDiscPhoto(r: ReceiptRow) {
  return /^(cover|stack):/.test(r.file_sha256 ?? '');
}

export function getReceipt(db: DB, id: number) {
  const r = db.prepare('SELECT * FROM supplier_receipts WHERE id = ?').get(id) as ReceiptRow | undefined;
  if (!r) return null;
  const items = db
    .prepare('SELECT * FROM supplier_receipt_items WHERE receipt_id = ? ORDER BY position')
    .all(id) as ItemRow[];
  return {
    ...toReceiptHeader(r),
    discPhoto: isDiscPhoto(r),
    items: items.map((i) => ({
      id: i.id,
      position: i.position,
      rawText: i.raw_text,
      productType: i.product_type,
      sku: i.sku,
      sourceTitle: i.source_title,
      title: i.title,
      quantity: i.quantity,
      unitCostKopecks: i.unit_cost_kopecks,
      action: i.action,
      productId: i.product_id,
      product: productBrief(db, i.product_id),
      suggestedProduct: productBrief(db, i.suggested_product_id),
      matchKind: i.match_kind,
      platform: i.platform,
      generation: i.generation,
      condition: i.condition,
      genreName: i.genre_name,
      salePriceKopecks: i.sale_price_kopecks,
      imageUrl: i.image_url,
      publish: i.publish === 1,
    })),
  };
}

export function listReceipts(db: DB) {
  const rows = db
    .prepare(
      `SELECT r.*, COUNT(i.id) AS items_count, COALESCE(SUM(CASE WHEN i.action != 'skip' THEN i.quantity * i.unit_cost_kopecks END), 0) AS total_cost,
         COALESCE(SUM(CASE WHEN i.action != 'skip' THEN i.quantity END), 0) AS units
       FROM supplier_receipts r LEFT JOIN supplier_receipt_items i ON i.receipt_id = r.id
       GROUP BY r.id ORDER BY r.id DESC LIMIT 100`,
    )
    .all() as (ReceiptRow & { items_count: number; total_cost: number; units: number })[];
  return rows.map((r) => ({ ...toReceiptHeader(r), itemsCount: r.items_count, units: r.units, totalCostKopecks: r.total_cost }));
}

// ------------------------------------------------------------ изменение

function requireDraft(db: DB, id: number): ReceiptRow {
  const r = db.prepare('SELECT * FROM supplier_receipts WHERE id = ?').get(id) as ReceiptRow | undefined;
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'Поступление не найдено');
  if (r.status !== 'draft') throw new HttpError(409, 'RECEIPT_APPLIED', 'Поступление уже проведено — изменить его нельзя');
  return r;
}

export function saveReceipt(db: DB, id: number, header: ReceiptHeaderInput, items: ReceiptItemInput[]) {
  db.transaction(() => {
    requireDraft(db, id);
    db.prepare(
      `UPDATE supplier_receipts SET supplier_name = ?, document_number = ?, document_date = ?, note = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
    ).run(header.supplierName, header.documentNumber, header.documentDate, header.note, id);
    db.prepare('DELETE FROM supplier_receipt_items WHERE receipt_id = ?').run(id);
    insertItems(db, id, items);
  })();
  return getReceipt(db, id)!;
}

export async function deleteDraftReceipt(db: DB, receiptsDir: string, id: number, actor: string) {
  const r = requireDraft(db, id);
  db.transaction(()=>{
    const deleted=db.prepare("DELETE FROM supplier_receipts WHERE id=? AND status='draft'").run(id);
    if(!deleted.changes) throw new HttpError(409,'RECEIPT_CHANGED','Поступление изменилось');
    db.prepare('INSERT INTO admin_activity(actor,action,detail) VALUES(?,?,?)').run(actor,'Удалён черновик','#'+id);
  }).immediate();
  if (r.file_name) await fs.rm(path.join(receiptsDir, path.basename(r.file_name)), { force: true });
}

export function receiptFilePath(db: DB, receiptsDir: string, id: number): { path: string; filename: string } | null {
  const r = db.prepare('SELECT file_name, original_filename FROM supplier_receipts WHERE id = ?').get(id) as
    | { file_name: string | null; original_filename: string | null }
    | undefined;
  if (!r?.file_name) return null;
  return { path: path.join(receiptsDir, path.basename(r.file_name)), filename: r.original_filename ?? `receipt-${id}.pdf` };
}

/** Средневзвешенная закупочная цена после прихода. */
export function weightedCost(oldStock: number, oldCost: number | null, qty: number, cost: number): number {
  if (oldCost === null || oldStock <= 0) return cost;
  return Math.round((oldStock * oldCost + qty * cost) / (oldStock + qty));
}

export interface ApplyResult {
  receiptId: number;
  restocked: number;
  created: number;
  hiddenWithoutCover: number;
  units: number;
  products: { id: number; title: string; stock: number; action: 'add_stock' | 'create' }[];
}

/**
 * Проводит поступление: пополняет остатки и создаёт новые товары в одной транзакции.
 * Повторное проведение невозможно (статус меняется атомарно).
 */
export function applyReceipt(db: DB, id: number, actor: string): ApplyResult {
  const run = db.transaction((): ApplyResult => {
    const receipt = requireDraft(db, id);
    const items = db
      .prepare('SELECT * FROM supplier_receipt_items WHERE receipt_id = ? ORDER BY position')
      .all(id) as ItemRow[];
    const active = items.filter((i) => i.action !== 'skip');

    const discReceipt = isDiscPhoto(receipt);
    const errors: { position: number; message: string }[] = [];
    for (const i of active) {
      if (discReceipt && i.unit_cost_kopecks <= 0) errors.push({ position: i.position, message: 'Введите закупочную цену диска' });
      if (i.action === 'add_stock') {
        if (!i.product_id || !productBrief(db, i.product_id)) errors.push({ position: i.position, message: 'Выберите товар для пополнения' });
      } else {
        if (!i.platform) errors.push({ position: i.position, message: 'Укажите платформу' });
        else if (i.platform === 'switch' && ['psn', 'ps_plus'].includes(i.product_type)) errors.push({ position: i.position, message: 'Выберите PlayStation для этой услуги' });
        else if (i.platform === 'playstation' && !i.generation && ['game', 'console'].includes(i.product_type)) errors.push({ position: i.position, message: 'Укажите поколение PlayStation' });
        if (!i.sale_price_kopecks) errors.push({ position: i.position, message: 'Укажите цену продажи' });
      }
    }
    if (active.length === 0) errors.push({ position: 0, message: 'Нет позиций для проведения' });
    if (errors.length) throw new HttpError(400, 'RECEIPT_INCOMPLETE', 'Заполните недостающие поля', { items: errors });

    const result: ApplyResult = { receiptId: id, restocked: 0, created: 0, hiddenWithoutCover: 0, units: 0, products: [] };
    const saveAlias = db.prepare(
      `INSERT INTO product_aliases (alias, product_id) VALUES (?, ?)
       ON CONFLICT(alias) DO UPDATE SET product_id = excluded.product_id`,
    );
    const linkItem = db.prepare('UPDATE supplier_receipt_items SET product_id = ? WHERE id = ?');

    for (const i of active) {
      let productId: number;
      if (i.action === 'add_stock') {
        const p = db
          .prepare('SELECT stock, purchase_price_kopecks, image_url FROM products WHERE id = ? AND deleted_at IS NULL')
          .get(i.product_id) as { stock: number; purchase_price_kopecks: number | null; image_url: string | null };
        const cost = weightedCost(p.stock, p.purchase_price_kopecks, i.quantity, i.unit_cost_kopecks);
        db.prepare(
          `UPDATE products SET stock = stock + ?, purchase_price_kopecks = ?,
             price_kopecks = COALESCE(?, price_kopecks), image_url = COALESCE(?, image_url),
             arrived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ?`,
        ).run(i.quantity, cost, i.sale_price_kopecks || null, i.image_url, i.product_id);
        productId = i.product_id!;
        if (i.sku) setProductSku(db, productId, i.sku);
        result.restocked++;
      } else {
        const publish = i.publish === 1;
        const created = createProduct(db, {
          sku: i.sku ?? undefined,
          title: i.title,
          productType: i.product_type,
          platform: i.platform!,
          generation: i.platform === 'playstation' ? i.generation : null,
          genreName: i.genre_name,
          condition: i.condition,
          priceKopecks: i.sale_price_kopecks!,
          stock: i.quantity,
          description: '',
          imageUrl: i.image_url,
          isActive: publish,
          purchasePriceKopecks: i.unit_cost_kopecks,
        });
        productId = created.id;
        if (!publish && !i.image_url) result.hiddenWithoutCover++;
        result.created++;
      }
      linkItem.run(productId, i.id);
      const key = aliasKey(i.source_title || i.title);
      if (key) saveAlias.run(key, productId);
      if (receipt.file_sha256?.startsWith('stack:')) {
        const serialKey = spineSerialAlias(i.raw_text);
        if (serialKey) saveAlias.run(serialKey, productId);
      }
      result.units += i.quantity;
      const after = db.prepare('SELECT title, stock FROM products WHERE id = ?').get(productId) as { title: string; stock: number };
      result.products.push({ id: productId, title: after.title, stock: after.stock, action: i.action === 'add_stock' ? 'add_stock' : 'create' });
    }

    const upd = db
      .prepare(
        `UPDATE supplier_receipts SET status = 'applied', applied_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), applied_by = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND status = 'draft'`,
      )
      .run(actor, receipt.id);
    if (upd.changes !== 1) throw new HttpError(409, 'RECEIPT_APPLIED', 'Поступление уже проведено');
    return result;
  });
  return run.immediate();
}
