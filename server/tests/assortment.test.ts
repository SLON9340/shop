import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { migrate, openDatabase } from '../src/db.js';
import { detectPlatform, type ParsedInvoice } from '../src/services/invoicePdf.js';
import { itemsFromParsed } from '../src/services/receipts.js';
import { ADMIN_TG_ID, makeApp, tma } from './helpers.js';

const headers = { authorization: tma(ADMIN_TG_ID) };

describe('ассортимент магазина', () => {
  it('покупатель и администратор фильтруют одинаковые категории и поколения', async () => {
    const { app } = await makeApp();
    const catalog = [
      ['game', 'PS3', 'Игра на диске'], ['console', 'PS3', 'Консоль Slim 160 ГБ'],
      ['console', 'PS3', 'Консоль Super Slim 500 ГБ'], ['controller', 'PS3', 'DualShock 3'],
      ['ssd', '', 'Samsung 990 EVO Plus 1 ТБ'],
      ['charger', 'PS5', 'Зарядная станция'], ['accessory', 'switch', 'Чехол Switch 2'],
      ['psn', '', 'Создание аккаунта PSN'], ['ps_plus', '', 'PS Plus на 3 месяца'],
    ];
    for (const [productType, system, title] of catalog) {
      const payload = { title, productType, platform: system === 'switch' ? 'switch' : 'playstation',
        generation: system === 'switch' ? null : system || null, condition: 'new', priceKopecks: 10000, stock: 1 };
      const result = await app.inject({ method: 'POST', url: '/api/admin/products', headers, payload });
      expect(result.statusCode).toBe(201);
      expect(result.json().product.productType).toBe(productType);
    }
    for (const url of ['/api/products', '/api/admin/products']) {
      for (const category of new Set(catalog.map(row => row[0]))) {
        const result = await app.inject({ url, headers, query: { productType: category! } });
        expect(result.json().products.map((p: { title: string }) => p.title).sort())
          .toEqual(catalog.filter(row => row[0] === category).map(row => row[2]).sort());
      }
      const ps3 = await app.inject({ url, headers, query: { generation: 'PS3', productType: 'controller' } });
      expect(ps3.json().products.map((p: { title: string }) => p.title)).toEqual(['DualShock 3']);
    }
    await app.close();
  });

  it('сопоставляет поступление с учётом категории, поколения и пометки Switch 2', async () => {
    const { app, product, db } = await makeApp();
    const ps5 = product('Тест', 1);
    db.prepare('INSERT INTO product_aliases (alias, product_id) VALUES (?, ?)').run('тест', ps5.id);
    const titles = ['Тест', 'Геймпад PS3', 'Чехол Nintendo Switch 2', 'Чехол Nintendo Switch', 'Подписка PS Plus'];
    const parsed: ParsedInvoice = { hasText: true, documentNumber: '', documentDate: '', supplierName: '',
      documentTotalKopecks: null, warnings: [], items: titles.map((title, i) => ({
        title, rawText: title, position: i + 1, quantity: 1, unitCostKopecks: 100, vatIncluded: false,
        condition: 'new', ...detectPlatform(i === 0 ? 'PS3' : title),
      })) };
    const items = itemsFromParsed(db, parsed);
    expect(items.map(i => [i.productType, i.platform, i.generation, i.action])).toEqual([
      ['game', 'playstation', 'PS3', 'create'], ['controller', 'playstation', 'PS3', 'create'],
      ['accessory', 'switch', null, 'create'], ['accessory', null, null, 'create'],
      ['ps_plus', 'playstation', null, 'create'],
    ]);
    await app.close();
  });

  it('переносит тип, поколение и модель из черновика в остатки после проведения', async () => {
    const { app, db } = await makeApp();
    const draft = await app.inject({ method: 'POST', url: '/api/admin/receipts', headers });
    const url = '/api/admin/receipts/' + draft.json().receipt.id;
    const item = { title: 'PS3 Super Slim 500 ГБ', productType: 'console', platform: 'playstation',
      generation: 'PS3', quantity: 2, unitCostKopecks: 700000, salePriceKopecks: 900000,
      action: 'create', imageUrl: 'https://example.com/ps3.jpg' };
    expect((await app.inject({ method: 'PUT', url, headers, payload: { items: [item] } })).statusCode).toBe(200);
    expect((await app.inject({ url, headers })).json().receipt.items[0]).toMatchObject(item);
    expect(db.prepare('SELECT count(*) FROM products').pluck().get()).toBe(0);
    expect((await app.inject({ method: 'POST', url: url + '/apply', headers })).statusCode).toBe(200);
    const catalog = await app.inject({ url: '/api/products?generation=PS3&productType=console' });
    expect(catalog.json().products[0]).toMatchObject({ title: item.title, productType: 'console', stock: 2, priceKopecks: 900000 });
    expect(catalog.json().products[0]).not.toHaveProperty('purchasePriceKopecks');
    await app.close();
  });

  it('миграция сохраняет ссылки заказов, поступлений и прежние идентификаторы', () => {
    const db = openDatabase(':memory:');
    const dir = new URL('../migrations/', import.meta.url);
    db.exec('CREATE TABLE schema_migrations(name TEXT PRIMARY KEY)');
    for (const name of fs.readdirSync(dir).filter(n => n < '005').sort()) {
      db.exec(fs.readFileSync(new URL(name, dir), 'utf8'));
      db.prepare('INSERT INTO schema_migrations VALUES (?)').run(name);
    }
    db.exec(`
      INSERT INTO products(id,title,title_search,platform,condition,price_kopecks,stock) VALUES(9,'Товар','товар','switch','new',45000,2);
      INSERT INTO orders(id,client_request_id,customer_name,contact,delivery_method,total_kopecks) VALUES(1,'old','Имя','@user','pickup',45000);
      INSERT INTO order_items(order_id,product_id,title_snapshot,unit_price_kopecks,quantity) VALUES(1,9,'Товар',45000,1);
      INSERT INTO product_aliases(alias,product_id) VALUES('товар',9);
      INSERT INTO supplier_receipts(id,created_by,source) VALUES(1,'admin','manual');
      INSERT INTO supplier_receipt_items(id,receipt_id,position,title,quantity,unit_cost_kopecks,action,product_id)
        VALUES(14,1,1,'Товар',2,10000,'add_stock',9);
      UPDATE sqlite_sequence SET seq=15 WHERE name='products';
    `);
    expect(migrate(db)).toContain('005_catalog_types.sql');
    expect(migrate(db)).toEqual([]);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    const row = db.prepare(`SELECT p.stock,p.product_type,i.id,o.quantity FROM products p
      JOIN supplier_receipt_items i ON i.product_id=p.id JOIN order_items o ON o.product_id=p.id
      JOIN product_aliases a ON a.product_id=p.id WHERE p.id=9`).get();
    expect(row).toEqual({ stock: 2, product_type: 'game', id: 14, quantity: 1 });
    expect(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='products'").pluck().get()).toBe(15);
    db.close();
  });
});
