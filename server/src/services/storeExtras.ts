import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import { getTelegramUser, requireAdmin } from '../auth.js';
import { HttpError } from '../errors.js';
import { createProduct, getProduct } from './products.js';
import { catalogPrices, activity } from './promotions.js';
import { formatRub } from '../money.js';
import { skuSchema } from './sku.js';

type Watch = {telegram_id:number;product_id:number;favorite:number;stock_alert:number;price_alert:number;last_price:number};
function currentPrice(ctx:AppContext, id:number, telegramId:number) {
  const product=getProduct(ctx.db,id);
  if (!product) return null;
  const user=ctx.db.prepare('SELECT id FROM users WHERE telegram_id=?').get(telegramId) as {id:number}|undefined;
  const priced=catalogPrices(ctx.db,[product],user?.id ?? 0)[0]!;
  const sale='sale' in priced ? priced.sale : undefined;
  return {product,price:sale?.priceKopecks ?? product.priceKopecks,expires:sale?.expires};
}

export async function notifyWatches(ctx:AppContext) {
  const {db,telegram,config}=ctx;
  if (!telegram || !config.appUrl) return;
  const watches=db.prepare('SELECT * FROM watches WHERE (stock_alert OR price_alert) AND lease_until<unixepoch()').all() as Watch[];
  for (const w of watches) {
    const current=currentPrice(ctx,w.product_id,w.telegram_id);
    if (!current || !current.product.stock) continue;
    const {price,product,expires}=current;
    const drop=w.price_alert && price<w.last_price;
    if (!drop && !w.stock_alert) {
      if (price!==w.last_price) db.prepare('UPDATE watches SET last_price=? WHERE telegram_id=? AND product_id=? AND last_price=?').run(price,w.telegram_id,w.product_id,w.last_price);
      continue;
    }
    const keys=[w.telegram_id,w.product_id];
    const leased=db.prepare('UPDATE watches SET lease_until=unixepoch()+120 WHERE telegram_id=? AND product_id=? AND lease_until<unixepoch() AND last_price=? AND stock_alert=? AND price_alert=?').run(...keys,w.last_price,w.stock_alert,w.price_alert);
    if (!leased.changes) continue;
    const lines=[product.title];
    if (w.stock_alert) lines.push('Снова в наличии');
    if (drop) lines.push(formatRub(w.last_price)+' → '+formatRub(price));
    if (drop && expires) lines.push('Акция до '+new Date(expires).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК');
    try {
      await telegram.call('sendMessage',{chat_id:w.telegram_id,text:lines.join('\n'),reply_markup:{inline_keyboard:[[{text:'Открыть товар',web_app:{url:new URL('/product/'+product.id,config.appUrl).href}}]]}});
      db.prepare('UPDATE watches SET stock_alert=0,last_price=?,lease_until=0 WHERE telegram_id=? AND product_id=? AND lease_until>0').run(price,...keys);
    } catch { /* Повтор после истечения аренды. */ }
  }
}

export function storeExtras(app:FastifyInstance,ctx:AppContext) {
  const {db,config}=ctx;
  function account(req:FastifyRequest) {
    const user=getTelegramUser(req,config);
    if (!user) throw new HttpError(401,'LOGIN','Откройте магазин в Telegram');
    return user.id;
  }
  app.get('/api/watches',async req=>({items:db.prepare('SELECT w.*,p.title FROM watches w JOIN products p ON p.id=w.product_id WHERE w.telegram_id=? AND p.is_active AND p.deleted_at IS NULL AND (favorite OR stock_alert OR price_alert) ORDER BY p.title').all(account(req))}));
  app.put('/api/watches/:id',async req=>{
    const tg=account(req);
    const {id}=z.object({id:z.coerce.number().int().positive()}).parse(req.params);
    const data=z.object({favorite:z.boolean(),price_alert:z.boolean(),stock_alert:z.boolean()}).parse(req.body);
    const current=currentPrice(ctx,id,tg);
    if (!current) throw new HttpError(404,'PRODUCT','Товар недоступен');
    db.prepare(`INSERT INTO watches(telegram_id,product_id,favorite,price_alert,stock_alert,last_price) VALUES(?,?,?,?,?,?)
      ON CONFLICT(telegram_id,product_id) DO UPDATE SET favorite=excluded.favorite,price_alert=excluded.price_alert,stock_alert=excluded.stock_alert,
      last_price=CASE WHEN watches.price_alert AND excluded.price_alert THEN watches.last_price ELSE excluded.last_price END,lease_until=0`)
      .run(tg,id,+data.favorite,+(data.favorite && data.price_alert),+data.stock_alert,current.price);
    return {ok:true};
  });
  app.get('/api/admin/demand',async req=>{
    requireAdmin(req,config);
    return {items:db.prepare('SELECT p.title,p.sku,count(*) AS waiting FROM watches w JOIN products p ON p.id=w.product_id WHERE stock_alert GROUP BY p.id ORDER BY waiting DESC').all()};
  });
  app.post('/api/admin/bundles',async req=>{
    const actor=requireAdmin(req,config);
    const input=z.object({title:z.string().trim().min(1).max(150),price:z.number().int().positive().max(10000000000),
      parts:z.array(z.object({sku:skuSchema,quantity:z.number().int().min(1).max(1000)})).min(2).max(30)}).parse(req.body);
    return db.transaction(()=>{
      const parts=input.parts.map(part=>{
        const row=db.prepare('SELECT id FROM products WHERE sku=? AND is_active AND deleted_at IS NULL AND id NOT IN (SELECT bundle_id FROM bundle_parts)').get(part.sku) as {id:number}|undefined;
        if (!row) throw new HttpError(400,'PART','Недоступный компонент: '+part.sku);
        return {...part,product:getProduct(db,row.id)!};
      });
      if (new Set(parts.map(p=>p.product.id)).size!==parts.length) throw new HttpError(400,'PART','Объедините одинаковые артикулы в одну строку');
      const first=parts[0]!.product;
      const bundle=createProduct(db,{title:input.title,priceKopecks:input.price,stock:0,platform:first.platform,generation:first.generation,condition:first.condition,
        genreName:null,isActive:true,imageUrl:first.imageUrl,description:'',productType:first.productType});
      for (const p of parts) db.prepare('INSERT INTO bundle_parts VALUES(?,?,?)').run(bundle.id,p.product.id,p.quantity);
      db.prepare('UPDATE products SET stock=(SELECT available FROM bundle_stock WHERE bundle_id=?) WHERE id=?').run(bundle.id,bundle.id);
      activity(db,actor,'Создан комплект',bundle.title);
      return {id:bundle.id};
    }).immediate();
  });
}
