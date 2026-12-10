import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { ADMIN_TG_ID, makeApp, orderBody, tma } from './helpers.js';

const headers = { authorization: tma(ADMIN_TG_ID) };

it('resolves an editable SKU and quotes one item consistently in the catalog and cart', async () => {
  const { app, db, product } = await makeApp();
  const other = product('Другой товар', 2);
  expect(other.sku).toBe('OG-' + other.id);
  const input = { sku: ' диск-07 ', title: 'Игра', platform: 'playstation', generation: 'PS4',
    condition: 'new', priceKopecks: 279000, stock: 3 };
  const create = (sku: string) => app.inject({method:'POST', url:'/api/admin/products', headers, payload:{...input, sku}});
  const created = (await create(input.sku)).json().product;
  expect(created.sku).toBe('ДИСК-07');
  expect((await create('Диск-07')).statusCode).toBe(409);
  const offer = { title:'Акция', code:null, kind:'fixed', amount:20000, sku:'диск-07',
    expires:new Date(Date.now()+3600000).toISOString() };
  const promote = (changes: Record<string, unknown>) => app.inject({method:'POST', url:'/api/admin/promotions', headers, payload:{...offer,...changes}});
  expect((await promote({sku:'несуществующий'})).statusCode).toBe(400);
  const promotion = await promote({});
  expect(promotion.statusCode).toBe(200);
  expect((await promote({minimum:280000, amount:100000})).statusCode).toBe(200);
  expect((await promote({code:'SECRET', amount:100000})).statusCode).toBe(200);
  const url = '/api/products/' + created.id;
  const update = (sku:string) => app.inject({method:'PUT', url:'/api/admin/products/'+created.id, headers, payload:{...input,sku}});
  expect((await update(other.sku)).statusCode).toBe(409);
  expect((await update('H1')).json().product.sku).toBe('H1');
  expect((await app.inject({url})).json().product.sale.priceKopecks).toBe(259000);
  const listed = (await app.inject({url:'/api/products'})).json().products as {id:number; sale?:{priceKopecks:number;percent:number}}[];
  const sale = listed.find(p => p.id === created.id)!.sale!;
  expect(Math.round(sale.percent)).toBe(7);
  expect(listed.find(p => p.id === other.id)?.sale).toBeUndefined();
  const items = [{productId:created.id, quantity:1}];
  expect((await app.inject({method:'POST', url:'/api/cart/check',payload:{items}})).json().totalKopecks).toBe(sale.priceKopecks);
  db.prepare('UPDATE promotions SET per_user=1 WHERE id=?').run(promotion.json().id);
  expect((await app.inject({url})).json().product.sale).toBeUndefined();
  expect((await app.inject({url,headers})).json().product.sale.priceKopecks).toBe(259000);
  expect((await app.inject({method:'POST',url:'/api/orders',headers,payload:orderBody(items,{expectedTotalKopecks:259000})})).statusCode).toBe(201);
  expect((await app.inject({url,headers})).json().product.sale).toBeUndefined();
  db.prepare("UPDATE promotions SET expires='2000-01-01T00:00:00Z'").run();
  expect((await app.inject({url,headers:{authorization:tma(1002)}})).json().product.sale).toBeUndefined();
  await app.close();
});

it('sends one new-order message to the configured Telegram group without an admin URL', async () => {
  const { db, config, product, app: fixture } = await makeApp({OWNER_CHAT_ID:'-1001234567890', APP_URL:'https://example.com'});
  const p = product('Игра', 3);
  const app = await buildApp({db, config, logger:false, telegram:null});
  const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"ok":true}'));
  try {
    const payload = orderBody([{productId:p.id,quantity:1}]);
    const submit = () => app.inject({method:'POST',url:'/api/orders',payload});
    const result = await submit();
    expect(result.statusCode).toBe(201);
    expect((await submit()).statusCode).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0]!;
    expect(String(url)).toMatch(/\/sendMessage$/);
    const message = JSON.parse(String(init?.body));
    expect(message.chat_id).toBe('-1001234567890');
    expect(message.text).toContain('Новый заказ №' + result.json().order.id);
    expect(message.text).toContain('@ivan_test');
    expect(message.text).not.toMatch(/Админка|\/admin\/orders/);
  } finally {
    send.mockRestore();
    await app.close();
    await fixture.close();
  }
});
