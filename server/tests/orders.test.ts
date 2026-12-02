import { describe, expect, it } from 'vitest';
import { changeOrderStatus, createOrder } from '../src/services/orders.js';
import { ADMIN_PASSWORD, ADMIN_TG_ID, makeApp, orderBody, stockOf, tma } from './helpers.js';

describe('Оформление заказа и остатки', () => {
  it('создаёт заказ, списывает остаток и считает сумму по ценам сервера', async () => {
    const { app, db, product, sent } = await makeApp();
    const p = product('Игра 1', 3, 1234_56);
    const res = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { authorization: tma(555) },
      payload: orderBody([{ productId: p.id, quantity: 2 }], { expectedTotalKopecks: 2469_12 }),
    });
    expect(res.statusCode).toBe(201);
    const { order } = res.json();
    expect(order.status).toBe('new'); // не «подтверждён», пока продавец не сменит статус
    expect(order.totalKopecks).toBe(2469_12);
    expect(stockOf(db, p.id)).toBe(1);
    const row = db.prepare('SELECT u.telegram_id FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?').get(order.id);
    expect(row).toEqual({ telegram_id: 555 });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent[0]).toContain(`Новый заказ №${order.id}`);
  });

  it('не даёт заказать больше, чем есть, и ничего не списывает', async () => {
    const { app, db, product } = await makeApp();
    const a = product('A', 5);
    const b = product('B', 1);
    const res = await app.inject({
      method: 'POST',
      url: '/api/orders',
      payload: orderBody([
        { productId: a.id, quantity: 2 },
        { productId: b.id, quantity: 2 },
      ]),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('STOCK_CONFLICT');
    expect(stockOf(db, a.id)).toBe(5); // транзакция откатилась целиком
    expect(stockOf(db, b.id)).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS c FROM orders').get()).toEqual({ c: 0 });
  });

  it('не позволяет обойти проверку дублями одной позиции', async () => {
    const { app, db, product } = await makeApp();
    const p = product('A', 1);
    const res = await app.inject({
      method: 'POST',
      url: '/api/orders',
      payload: orderBody([
        { productId: p.id, quantity: 1 },
        { productId: p.id, quantity: 1 },
      ]),
    });
    expect(res.statusCode).toBe(409);
    expect(stockOf(db, p.id)).toBe(1);
  });

  it('последний экземпляр достаётся только одному из одновременных покупателей', async () => {
    const { app, db, product } = await makeApp();
    const p = product('Последний', 1);
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        app.inject({
          method: 'POST',
          url: '/api/orders',
          headers: { authorization: tma(700 + i) },
          payload: orderBody([{ productId: p.id, quantity: 1 }]),
        }),
      ),
    );
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes).toEqual([201, 409, 409, 409, 409]);
    expect(stockOf(db, p.id)).toBe(0);
  });

  it('то же на уровне сервиса: два соединения с одной БД-файлом', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { openDatabase, migrate } = await import('../src/db.js');
    const { createProduct } = await import('../src/services/products.js');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shop-')), 'db.sqlite');
    const db1 = openDatabase(file);
    migrate(db1);
    const db2 = openDatabase(file); // отдельное соединение, как второй процесс
    const p = createProduct(db1, {
      title: 'X', platform: 'switch', generation: null, genreName: null, condition: 'new',
      priceKopecks: 100, stock: 1, description: '', imageUrl: null, isActive: true,
    });
    const input = (id: string) => ({
      clientRequestId: id, items: [{ productId: p.id, quantity: 1 }], customerName: 'A', contact: 'B',
      deliveryMethod: 'pickup' as const, deliveryAddress: null, comment: '',
    });
    expect(createOrder(db1, input(crypto.randomUUID()), null).created).toBe(true);
    expect(() => createOrder(db2, input(crypto.randomUUID()), null)).toThrow(/закончился|количестве/);
    db1.close();
    db2.close();
  });

  it('повторная отправка с тем же ключом не создаёт второй заказ', async () => {
    const { app, db, product } = await makeApp();
    const p = product('A', 5);
    const body = orderBody([{ productId: p.id, quantity: 1 }]);
    const r1 = await app.inject({ method: 'POST', url: '/api/orders', payload: body });
    const r2 = await app.inject({ method: 'POST', url: '/api/orders', payload: body });
    expect(r1.statusCode).toBe(201);
    expect(r2.statusCode).toBe(200);
    expect(r2.json().order.id).toBe(r1.json().order.id);
    expect(stockOf(db, p.id)).toBe(4);
  });

  it('отказывает, если цена изменилась после просмотра корзины', async () => {
    const { app, product } = await makeApp();
    const p = product('A', 5, 500_00);
    const res = await app.inject({
      method: 'POST',
      url: '/api/orders',
      payload: orderBody([{ productId: p.id, quantity: 1 }], { expectedTotalKopecks: 400_00 }),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('PRICE_CHANGED');
  });

  it('проверяет поля формы и требует адрес для доставки', async () => {
    const { app, product } = await makeApp();
    const p = product('A', 5);
    const res = await app.inject({
      method: 'POST',
      url: '/api/orders',
      payload: orderBody([{ productId: p.id, quantity: 1 }], { deliveryMethod: 'delivery', customerName: ' ' }),
    });
    expect(res.statusCode).toBe(400);
    expect(Object.keys(res.json().error.details.fields)).toEqual(expect.arrayContaining(['customerName', 'deliveryAddress']));
  });

  it('отклоняет поддельные initData', async () => {
    const { app, product } = await makeApp();
    const p = product('A', 5);
    const forged = tma(1).replace(/hash=[a-f0-9]+/, 'hash=' + '0'.repeat(64));
    const res = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { authorization: forged },
      payload: orderBody([{ productId: p.id, quantity: 1 }]),
    });
    expect(res.statusCode).toBe(401);
  });

  it('может требовать Telegram для заказа', async () => {
    const { app, product } = await makeApp({ ALLOW_ANONYMOUS_ORDERS: 'false' });
    const p = product('A', 5);
    const res = await app.inject({ method: 'POST', url: '/api/orders', payload: orderBody([{ productId: p.id, quantity: 1 }]) });
    expect(res.statusCode).toBe(401);
  });

  it('проверка корзины сообщает о нехватке', async () => {
    const { app, product } = await makeApp();
    const p = product('A', 2);
    const res = await app.inject({ method: 'POST', url: '/api/cart/check', payload: { items: [{ productId: p.id, quantity: 3 }] } });
    expect(res.json().ok).toBe(false);
    expect(res.json().lines[0]).toMatchObject({ problem: 'INSUFFICIENT_STOCK', available: 2 });
  });
});

describe('Статусы заказа и отмена', () => {
  it('при отмене возвращает остаток ровно один раз', async () => {
    const { app, db, product } = await makeApp();
    const p = product('A', 3);
    const created = await app.inject({ method: 'POST', url: '/api/orders', payload: orderBody([{ productId: p.id, quantity: 2 }]) });
    const id = created.json().order.id;
    expect(stockOf(db, p.id)).toBe(1);

    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/orders/${id}/status`,
      headers: { authorization: tma(ADMIN_TG_ID, 'owner') },
      payload: { status: 'cancelled' },
    });
    expect(res.statusCode).toBe(200);
    expect(stockOf(db, p.id)).toBe(3);
    // повторная отмена — без изменений
    changeOrderStatus(db, id, 'cancelled', 'test');
    expect(stockOf(db, p.id)).toBe(3);
    // из отменённого перейти нельзя
    expect(() => changeOrderStatus(db, id, 'confirmed', 'test')).toThrow(/Нельзя/);
    const history = res.json().order.history.map((h: { toStatus: string }) => h.toStatus);
    expect(history).toEqual(['new', 'cancelled']);
  });

  it('запрещает недопустимые переходы', async () => {
    const { app, db, product } = await makeApp();
    const p = product('A', 3);
    const created = await app.inject({ method: 'POST', url: '/api/orders', payload: orderBody([{ productId: p.id, quantity: 1 }]) });
    const id = created.json().order.id;
    expect(() => changeOrderStatus(db, id, 'completed', 'test')).toThrow(/Нельзя/);
    changeOrderStatus(db, id, 'confirmed', 'test');
    changeOrderStatus(db, id, 'ready', 'test');
    expect(changeOrderStatus(db, id, 'completed', 'test').status).toBe('completed');
  });
});

describe('Доступ к админке', () => {
  it('без авторизации — 401, обычный пользователь Telegram — 403', async () => {
    const { app } = await makeApp();
    expect((await app.inject({ method: 'GET', url: '/api/admin/orders' })).statusCode).toBe(401);
    const asBuyer = await app.inject({ method: 'GET', url: '/api/admin/orders', headers: { authorization: tma(555) } });
    expect(asBuyer.statusCode).toBe(403);
    const fake = await app.inject({ method: 'GET', url: '/api/admin/orders', headers: { 'x-admin-session': 'eyJzdWIiOiJhZG1pbiJ9.bad' } });
    expect(fake.statusCode).toBe(401);
  });

  it('администратор по Telegram ID и по паролю получает доступ', async () => {
    const { app } = await makeApp();
    const byTg = await app.inject({ method: 'GET', url: '/api/admin/orders', headers: { authorization: tma(ADMIN_TG_ID) } });
    expect(byTg.statusCode).toBe(200);
    const bad = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: 'wrong' } });
    expect(bad.statusCode).toBe(401);
    const login = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: ADMIN_PASSWORD } });
    const { token } = login.json();
    const byPwd = await app.inject({ method: 'GET', url: '/api/admin/products', headers: { 'x-admin-session': token } });
    expect(byPwd.statusCode).toBe(200);
  });

  it('создание товара проверяет данные и не принимает http/javascript ссылки', async () => {
    const { app } = await makeApp();
    const headers = { authorization: tma(ADMIN_TG_ID) };
    const base = { title: 'Новая', platform: 'switch', condition: 'new', priceKopecks: 1000, stock: 1 };
    const bad = await app.inject({ method: 'POST', url: '/api/admin/products', headers, payload: { ...base, imageUrl: 'javascript:alert(1)' } });
    expect(bad.statusCode).toBe(400);
    const noGen = await app.inject({ method: 'POST', url: '/api/admin/products', headers, payload: { ...base, platform: 'playstation' } });
    expect(noGen.statusCode).toBe(400);
    const ok = await app.inject({ method: 'POST', url: '/api/admin/products', headers, payload: { ...base, genreName: 'Гонки' } });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().product.genre.name).toBe('Гонки');
  });
});

describe('Настройки магазина', () => {
  it('по умолчанию магазин OPENGAMER, оплата — у @Opengamer555', async () => {
    const { app } = await makeApp();
    const cfg = (await app.inject({ method: 'GET', url: '/api/config' })).json();
    expect(cfg.shopName).toBe('OPENGAMER');
    expect(cfg.sellerUsername).toBe('Opengamer555');
    const custom = await makeApp({ SELLER_TELEGRAM_USERNAME: '@other_admin' });
    expect((await custom.app.inject({ method: 'GET', url: '/api/config' })).json().sellerUsername).toBe('other_admin');
  });
});
