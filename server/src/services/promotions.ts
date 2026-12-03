import { z } from 'zod';
import type { DB } from '../db.js';
import { HttpError } from '../errors.js';
import { productTypes } from './productTypes.js';

export const promotionSchema = z.object({
  title: z.string().trim().min(1).max(100),
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/).transform(s => s.toUpperCase()).nullable(),
  kind: z.enum(['percent','fixed']), amount: z.number().int().positive().max(10000000000),
  expires: z.iso.datetime(), minimum: z.number().int().nonnegative().default(0),
  max_uses: z.number().int().positive().nullable().default(null),
  per_user: z.number().int().positive().nullable().default(null),
  product_id: z.number().int().positive().nullable().default(null),
  category: z.enum(productTypes).nullable().default(null),
  system: z.enum(['PS3','PS4','PS5','switch']).nullable().default(null),
}).refine(p => Date.parse(p.expires)>Date.now() && (p.kind !== 'percent' || p.amount<=100), 'Проверьте срок и размер скидки');
type Promotion = z.infer<typeof promotionSchema> & { id: number };

export function quoteDiscount(db: DB, lines: {productId:number; unitPriceKopecks:number; requested:number; problem:unknown}[], subtotal:number, code:string, user:number|null) {
  const offers = db.prepare(`SELECT p.* FROM promotions p WHERE enabled=1 AND julianday(expires)>julianday('now')
    AND minimum<=? AND (code IS NULL OR code=?) AND (max_uses IS NULL OR max_uses>(SELECT count(*) FROM order_discounts d WHERE d.promotion_id=p.id))
    AND (per_user IS NULL OR (? IS NOT NULL AND per_user>(SELECT count(*) FROM order_discounts d JOIN orders o ON o.id=d.order_id WHERE d.promotion_id=p.id AND o.user_id=?))) ORDER BY id`).all(subtotal,code,user,user) as Promotion[];
  const lookup = db.prepare('SELECT product_type, platform, generation FROM products WHERE id=?');
  const eligible = lines.filter(l=>!l.problem).map(l=>({...l,...lookup.get(l.productId) as {product_type:string;platform:string;generation:string|null}}));
  let best = { id:0, title:'', discount:0 };
  let validCode = !code;
  for (const p of offers) {
    const base = eligible.filter(l=>(!p.product_id || p.product_id===l.productId) && (!p.category || p.category===l.product_type)
      && (!p.system || p.system===(l.generation ?? l.platform))).reduce((s,l)=>s+l.requested*l.unitPriceKopecks,0);
    if (!base) continue;
    if (p.code) validCode=true;
    const discount = p.kind==='fixed' ? Math.min(base,p.amount) : Math.round(base*p.amount/100);
    if (discount>best.discount) best={id:p.id,title:p.title,discount};
  }
  if (!validCode) throw new HttpError(400,'INVALID_PROMO','Промокод недоступен для этой корзины или срок его действия истёк');
  return best;
}
export function activity(db:DB,actor:string,action:string,detail:string) {
  db.prepare('INSERT INTO admin_activity(actor,action,detail) VALUES(?,?,?)').run(actor,action,detail);
}
