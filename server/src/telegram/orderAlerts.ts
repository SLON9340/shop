import type { FastifyBaseLogger } from 'fastify';
import type { AppContext } from '../app.js';
import { getOrder } from '../services/orders.js';
import { formatOrderMessage } from './notify.js';

export async function deliverOrderAlert(ctx:AppContext,id:number,log:FastifyBaseLogger) {
  const {db}=ctx;
  const lease=db.prepare('UPDATE order_alerts SET attempts=attempts+1,next_attempt=unixepoch()+120 WHERE order_id=? AND sent=0 AND next_attempt<=unixepoch() RETURNING attempts').get(id) as {attempts:number}|undefined;
  if (!lease) return;
  try {
    const order=getOrder(db,id)!;
    const message={...order, telegramUsername:order.telegram?.username??null, telegramId:order.telegram?.id??null};
    let text=formatOrderMessage(message);
    if (text.length>4096) text='🆕 <b>Новый заказ №'+id+'</b>\nПозиций: '+order.items.length+'\nИтого: '+(order.totalKopecks/100).toLocaleString('ru-RU')+' ₽';
    if (order.status !== 'new') text='Заказ №'+id+' · '+({confirmed:'подтверждён',ready:'готов к выдаче',shipped:'передан в доставку',completed:'выполнен',cancelled:'отменён'}[order.status]);
    await ctx.notifier.send(text,order.status==='new' ? id : undefined);
    db.prepare('UPDATE order_alerts SET sent=1 WHERE order_id=?').run(id);
  } catch(err) {
    const delay=Math.min(1800,30*2**Math.min(lease.attempts-1,6));
    db.prepare('UPDATE order_alerts SET next_attempt=unixepoch()+? WHERE order_id=? AND sent=0 AND attempts=?').run(delay,id,lease.attempts);
    log.warn({orderId:id,retrySeconds:delay,reason:err instanceof Error?err.message:'Ошибка отправки'},'Уведомление группы ожидает повтора');
  }
}

export async function retryOrderAlerts(ctx:AppContext,log:FastifyBaseLogger) {
  const pending=ctx.db.prepare('SELECT order_id FROM order_alerts WHERE sent=0 AND next_attempt<=unixepoch() ORDER BY next_attempt,order_id LIMIT 20').all() as {order_id:number}[];
  for (const row of pending) await deliverOrderAlert(ctx,row.order_id,log);
}
