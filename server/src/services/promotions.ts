import { z } from 'zod';
import type { DB } from '../db.js';
import { HttpError } from '../errors.js';
import type { ProductDto } from './products.js';
import { skuSchema } from './sku.js';
import { productTypes } from './productTypes.js';

export const promotionSchema = z.object({
  title: z.string().trim().min(1).max(100),
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/).transform(s => s.toUpperCase()).nullable(),
  kind: z.enum(['percent','fixed']), amount: z.number().int().positive().max(10000000000),
  expires: z.iso.datetime(), minimum: z.number().int().nonnegative().default(0),
  max_uses: z.number().int().positive().nullable().default(null),
  per_user: z.number().int().positive().nullable().default(null),
  sku: skuSchema.optional(),
  product_id: z.number().int().positive().nullable().default(null),
  category: z.enum(productTypes).nullable().default(null),
  system: z.enum(['PS3','PS4','PS5','switch']).nullable().default(null),
}).refine(p => Date.parse(p.expires)>Date.now() && (p.kind !== 'percent' || p.amount<=100), 'Проверьте срок и размер скидки');
type Promotion = z.infer<typeof promotionSchema> & { id: number };

function availablePromotions(db: DB, code: string, user: number | null): Promotion[] {
  return db.prepare(`SELECT p.* FROM promotions p WHERE enabled=1 AND julianday(expires)>julianday('now')
    AND (code IS NULL OR code=?) AND (max_uses IS NULL OR max_uses>(SELECT count(*) FROM order_discounts d WHERE d.promotion_id=p.id))
    AND (per_user IS NULL OR (? IS NOT NULL AND per_user>(SELECT count(*) FROM order_discounts d JOIN orders o ON o.id=d.order_id WHERE d.promotion_id=p.id AND o.user_id=?))) ORDER BY id`).all(code,user,user) as Promotion[];
}

type PriceLine = {productId: number; unitPriceKopecks: number; requested: number; product_type: string; platform: string; generation: string | null};

function bestDiscount(offers: Promotion[], lines: PriceLine[], subtotal: number, code: string) {
  let offer: Promotion | undefined;
  let discount = 0;
  let validCode = !code;
  for (const p of offers) {
    if (p.minimum > subtotal) continue;
    const base = lines.filter(l =>
      (!p.product_id || p.product_id === l.productId) &&
      (!p.category || p.category === l.product_type) &&
      (!p.system || p.system === (l.generation ?? l.platform))
    ).reduce((sum, line) => sum + line.requested * line.unitPriceKopecks, 0);
    if (!base) continue;
    if (p.code) validCode = true;
    const saving = p.kind === 'fixed' ? Math.min(base, p.amount) : Math.round(base * p.amount / 100);
    if (saving > discount) {
      discount = saving;
      offer = p;
    }
  }
  if (!validCode) throw new HttpError(400,'INVALID_PROMO','Промокод недоступен для этой корзины или срок его действия истёк');
  return { offer, discount };
}

export function quoteDiscount(db: DB, lines: {productId:number; unitPriceKopecks:number; requested:number; problem:unknown}[], subtotal:number, code:string, user:number|null) {
  const lookup = db.prepare('SELECT product_type, platform, generation FROM products WHERE id=?');
  const eligible = lines.filter(l => !l.problem).map(l => ({
    ...l, ...lookup.get(l.productId) as Pick<PriceLine, 'product_type' | 'platform' | 'generation'>
  }));
  const {offer, discount} = bestDiscount(availablePromotions(db, code, user), eligible, subtotal, code);
  return {id: offer?.id ?? 0, title: offer?.title ?? '', discount};
}

export function catalogPrices(db: DB, products: ProductDto[], userId: number | null) {
  const offers = availablePromotions(db, '', userId);
  return products.map(product => {
    if (!offers.length || !product.stock) return product;
    const line = {productId: product.id, unitPriceKopecks: product.priceKopecks, requested: 1,
      product_type: product.productType, platform: product.platform, generation: product.generation};
    const {offer, discount} = bestDiscount(offers, [line], product.priceKopecks, '');
    if (!offer) return product;
    const percent = offer.kind === 'percent' ? offer.amount : 100 * discount / product.priceKopecks;
    return {...product, sale: {priceKopecks: product.priceKopecks - discount, percent,
      expires: offer.expires, fixed: offer.kind === 'fixed'}};
  });
}
export function activity(db:DB,actor:string,action:string,detail:string) {
  db.prepare('INSERT INTO admin_activity(actor,action,detail) VALUES(?,?,?)').run(actor,action,detail);
}
