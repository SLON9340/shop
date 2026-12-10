import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyBaseLogger } from 'fastify';
import type { AppContext } from '../app.js';
import { RateLimiter } from '../auth.js';
import { HttpError } from '../errors.js';
import { formatRub } from '../money.js';
import { checkCart, createOrder, upsertTelegramUser, type OrderDto } from '../services/orders.js';
import { createOrderSchema } from '../validation.js';
import type { TelegramApi } from './botApi.js';
import { deliverOrderAlert } from './orderAlerts.js';
import { notifyCustomer } from './customerNotify.js';

type Draft = {token:string;payload:string;owner:number|null;order_id:number|null};
export function announceOrder(ctx:AppContext,order:OrderDto,log:FastifyBaseLogger) {
  void deliverOrderAlert(ctx,order.id,log).catch(err=>log.error({err,orderId:order.id},'Ошибка очереди уведомлений'));
  void notifyCustomer(ctx.telegram,ctx.config,order,'new',log);
}

export function chatCheckoutRoutes(app:FastifyInstance,ctx:AppContext) {
  const {db,telegram}=ctx;
  const cleanup=setInterval(()=>db.prepare('DELETE FROM chat_checkouts WHERE expires<=unixepoch()').run(),600000);
  cleanup.unref();
  app.addHook('onClose',async()=>{clearInterval(cleanup);});
  let botName='';
  const limiter=new RateLimiter(20,600000);
  app.post('/api/chat-checkout',async req=>{
    limiter.check(req.ip);
    const input=createOrderSchema.parse(req.body);
    if (!telegram || !ctx.config.telegramWebhook) throw new HttpError(503,'BOT','Оформление через чат временно недоступно');
    if (!botName) botName=(await telegram.call<{username:string}>('getMe',{})).username;
    const token=db.transaction(()=>{
      db.prepare('DELETE FROM chat_checkouts WHERE expires<=unixepoch()').run();
      const existing=db.prepare('SELECT token,payload FROM chat_checkouts WHERE request_id=?').get(input.clientRequestId) as Draft|undefined;
      const payload=JSON.stringify(input);
      if (existing?.payload===payload) return existing.token;
      if (existing) throw new HttpError(409,'CHANGED','Обновите оформление корзины');
      const key=randomBytes(24).toString('base64url');
      db.prepare('INSERT INTO chat_checkouts(token,request_id,payload,expires) VALUES(?,?,?,unixepoch()+1800)').run(key,input.clientRequestId,payload);
      return key;
    }).immediate();
    return {url:'https://t.me/'+botName+'?start=cart_'+token};
  });
}

export async function chatCheckout(ctx:AppContext,api:TelegramApi,user:{id:number;username?:string},token:string,quoted:number|null,log:FastifyBaseLogger) {
  const send=(text:string,extra={})=>api.call('sendMessage',{chat_id:user.id,text,...extra});
  const {db}=ctx;
  try {
    const result=db.transaction(()=>{
      const draft=db.prepare('SELECT * FROM chat_checkouts WHERE token=? AND expires>unixepoch()').get(token) as Draft|undefined;
      if (!draft || (draft.owner!==null && draft.owner!==user.id)) throw new HttpError(400,'EXPIRED','Ссылка недоступна. Передайте корзину с сайта ещё раз.');
      if (draft.order_id) return {done:draft.order_id};
      if (quoted!==null && draft.owner!==user.id) throw new HttpError(400,'START','Сначала откройте ссылку из корзины.');
      db.prepare('UPDATE chat_checkouts SET owner=? WHERE token=?').run(user.id,token);
      const input=createOrderSchema.parse(JSON.parse(draft.payload));
      const uid=upsertTelegramUser(db,user.id,user.username??null);
      const check=checkCart(db,input.items,input.promoCode,uid);
      if (!check.ok) throw new HttpError(409,'STOCK','Наличие изменилось. Обновите корзину на сайте.');
      if (quoted!==check.totalKopecks) return {check,input};
      const {order}=createOrder(db,{...input,clientRequestId:randomUUID(),deliveryAddress:input.deliveryAddress??null,
        expectedTotalKopecks:quoted,notifyCustomer:true},uid);
      db.prepare('UPDATE chat_checkouts SET order_id=? WHERE token=?').run(order.id,token);
      return {order};
    }).immediate();
    if (result.order) {announceOrder(ctx,result.order,log);return;}
    if (result.done !== undefined) {await send('Корзина уже оформлена. Заказ №'+result.done);return;}
    const {check,input}=result;
    const lines=check.lines.map(l=>l.title+' × '+l.requested+' — '+formatRub(l.requested*l.unitPriceKopecks));
    let chunk='Ваша корзина';
    for (const line of lines) {
      if (chunk.length+line.length>3500) {await send(chunk);chunk='';}
      chunk+='\n'+line;
    }
    await send(chunk);
    const summary=[input.deliveryMethod==='pickup'?'Самовывоз':'Доставка: '+input.deliveryAddress,
      input.contact,check.promotion.discount?'Скидка: '+formatRub(check.promotion.discount):'',
      'Итого: '+formatRub(check.totalKopecks),'После подтверждения бот будет присылать статусы заказа в этот чат.'].filter(Boolean).join('\n');
    await send(summary,{reply_markup:{inline_keyboard:[[{text:'Подтвердить заказ',callback_data:'buy:'+token+':'+check.totalKopecks}]]}});
  } catch(e) {if(e instanceof HttpError) await send(e.message);else throw e;}
}
