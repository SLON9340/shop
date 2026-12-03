import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseInvoice, parseInvoicePdf, parseNumberCell, type PdfLine } from '../src/services/invoicePdf.js';
import { weightedCost } from '../src/services/receipts.js';
import { webhookSecret, type TelegramApi } from '../src/telegram/botApi.js';
import { ADMIN_TG_ID, BOT_TOKEN, makeApp, stockOf, tma } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// Тестовая накладная с вымышленным поставщиком и товарами (сгенерирована из HTML).
const SAMPLE_PDF = fs.readFileSync(path.join(here, 'fixtures/invoice-sample.pdf'));
const admin: Record<string, string> = { authorization: tma(ADMIN_TG_ID, 'owner') };

function multipart(filename: string, content: Buffer, type = 'application/pdf', extraHeaders: Record<string, string> = admin) {
  const boundary = '----test' + Math.random().toString(16).slice(2);
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload: body, headers: { ...extraHeaders, 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

function line(y: number, ...cells: [number, string][]): PdfLine {
  return { y, h: 7, cells: cells.map(([x, text]) => ({ x, x2: x + text.length * 3, text })) };
}

describe('разбор накладной', () => {
  it('числа в русском формате', () => {
    expect(parseNumberCell('2 500,00')).toBe(25_000_000);
    expect(parseNumberCell('1,000')).toBe(10_000);
    expect(parseNumberCell('1250.5')).toBe(12_505_000);
    expect(parseNumberCell('20%')).toBeNull();
    expect(parseNumberCell('A-1001')).toBeNull();
  });

  it('PDF: позиции, перенос названия, НДС, реквизиты', async () => {
    const r = await parseInvoicePdf(new Uint8Array(SAMPLE_PDF));
    expect(r.documentNumber).toBe('ТП-0457');
    expect(r.documentDate).toBe('2026-11-14');
    expect(r.supplierName).toBe('ООО «Тестовый поставщик»');
    expect(r.items).toHaveLength(3);
    expect(r.items[0]).toMatchObject({ quantity: 3, unitCostKopecks: 3000_00, platform: 'playstation', generation: 'PS5', vatIncluded: true });
    expect(r.items[1]!.title).toBe('Игра Вымышленное приключение для PlayStation 4 с очень длинным названием издания');
    expect(r.items[1]).toMatchObject({ quantity: 1, unitCostKopecks: 1500_60, generation: 'PS4' });
    expect(r.items[2]).toMatchObject({ quantity: 2, unitCostKopecks: 3600_00, platform: null });
    expect(r.documentTotalKopecks).toBe(17_700_60);
    expect(r.warnings.join(' ')).not.toMatch(/не совпадает/);
  });

  it('строки без НДС, количество «1,000», номер строки не путается с количеством', () => {
    const r = parseInvoice([
      [
        line(500, [20, '№'], [80, 'Наименование'], [300, 'Кол-во'], [400, 'Цена'], [500, 'Сумма']),
        line(480, [20, '1'], [80, 'Тестовая игра Switch 2'], [250, 'шт'], [300, '1,000'], [400, '1 999,00'], [500, '1 999,00']),
        line(470, [20, '2'], [80, 'Другая тестовая игра PS5 б/у'], [250, 'шт'], [300, '4'], [400, '500,25'], [500, '2 001,00']),
        line(450, [20, 'Итого'], [500, '4 000,00']),
      ],
    ]);
    expect(r.items).toHaveLength(2);
    expect(r.items[0]).toMatchObject({ title: 'Тестовая игра Switch 2', quantity: 1, unitCostKopecks: 1999_00, vatIncluded: false, platform: 'switch' });
    expect(r.items[1]).toMatchObject({ quantity: 4, unitCostKopecks: 500_25, condition: 'used', generation: 'PS5' });
    expect(r.documentTotalKopecks).toBe(4000_00);
  });

  it('скан без текста — предупреждение', () => {
    const r = parseInvoice([[]]);
    expect(r.items).toHaveLength(0);
    expect(r.hasText).toBe(false);
    expect(r.warnings[0]).toMatch(/скан/);
  });

  it('средневзвешенная закупочная цена', () => {
    expect(weightedCost(0, 1000_00, 3, 1200_00)).toBe(1200_00);
    expect(weightedCost(2, null, 3, 1200_00)).toBe(1200_00);
    expect(weightedCost(1, 1000_00, 3, 1200_00)).toBe(1150_00);
  });
});

describe('поступления через админку', () => {
  it('без прав администратора — нельзя', async () => {
    const { app } = await makeApp();
    expect((await app.inject({ method: 'GET', url: '/api/admin/receipts' })).statusCode).toBe(401);
    const buyer = await app.inject({ method: 'GET', url: '/api/admin/receipts', headers: { authorization: tma(555) } });
    expect(buyer.statusCode).toBe(403);
  });

  it('загрузка PDF → черновик → проведение', async () => {
    const { app, db, product } = await makeApp();
    const existing = product('Тестовая гонка', 1, 4990_00);
    db.prepare('UPDATE products SET purchase_price_kopecks = ? WHERE id = ?').run(2800_00, existing.id);

    const up = await app.inject({ method: 'POST', url: '/api/admin/receipts/upload', ...multipart('nakl.pdf', SAMPLE_PDF) });
    expect(up.statusCode).toBe(201);
    const created = up.json().result;
    expect(created).toMatchObject({ duplicate: false, itemsCount: 3, restockCount: 1, createCount: 2 });

    // Та же накладная повторно — новый черновик не создаётся.
    const again = await app.inject({ method: 'POST', url: '/api/admin/receipts/upload', ...multipart('copy.pdf', SAMPLE_PDF) });
    expect(again.json().result).toMatchObject({ duplicate: true, id: created.id });

    const notPdf = await app.inject({ method: 'POST', url: '/api/admin/receipts/upload', ...multipart('x.pdf', Buffer.from('hello')) });
    expect(notPdf.statusCode).toBe(415);

    const { receipt } = (await app.inject({ method: 'GET', url: `/api/admin/receipts/${created.id}`, headers: admin })).json();
    expect(receipt.items[0]).toMatchObject({ action: 'add_stock', productId: existing.id, matchKind: 'exact' });

    // Без цены продажи у новых товаров провести нельзя.
    const incomplete = await app.inject({ method: 'POST', url: `/api/admin/receipts/${created.id}/apply`, headers: admin });
    expect(incomplete.statusCode).toBe(400);
    expect(incomplete.json().error.code).toBe('RECEIPT_INCOMPLETE');
    expect(stockOf(db, existing.id)).toBe(1);

    const items = receipt.items.map((i: Record<string, unknown>, idx: number) => ({
      ...i,
      sku: idx === 2 ? null : 'игра-' + idx,
      salePriceKopecks: idx === 0 ? null : 4500_00,
      imageUrl: idx === 1 ? 'https://example.com/cover.jpg' : null,
      platform: idx === 2 ? 'switch' : i.platform,
      publish: idx !== 2,
    }));
    const saved = await app.inject({ method: 'PUT', url: `/api/admin/receipts/${created.id}`, headers: admin, payload: { supplierName: 'ООО «Тестовый поставщик»', items } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().receipt.items[1].sku).toBe('ИГРА-1');
    expect(db.prepare('SELECT sku FROM products WHERE id=?').get(existing.id)).toEqual({sku: existing.sku});

    const applied = await app.inject({ method: 'POST', url: `/api/admin/receipts/${created.id}/apply`, headers: admin });
    expect(applied.statusCode).toBe(200);
    expect(db.prepare('SELECT sku FROM products WHERE sku LIKE ? ORDER BY id').all('ИГРА-%')).toEqual([{sku:'ИГРА-0'}, {sku:'ИГРА-1'}]);
    expect(applied.json().result).toMatchObject({ restocked: 1, created: 2, units: 6, hiddenWithoutCover: 1 });

    // Остаток +3, закупочная цена — средневзвешенная, цена продажи не изменилась.
    const p = db.prepare('SELECT stock, price_kopecks, purchase_price_kopecks FROM products WHERE id = ?').get(existing.id);
    expect(p).toEqual({ stock: 4, price_kopecks: 4990_00, purchase_price_kopecks: Math.round((2800_00 + 3 * 3000_00) / 4) });

    const fresh = db.prepare(`SELECT title, stock, price_kopecks, purchase_price_kopecks, is_active, generation FROM products WHERE id != ? ORDER BY id`).all(existing.id);
    expect(fresh).toEqual([
      { title: receipt.items[1].title, stock: 1, price_kopecks: 4500_00, purchase_price_kopecks: 1500_60, is_active: 1, generation: 'PS4' },
      { title: receipt.items[2].title, stock: 2, price_kopecks: 4500_00, purchase_price_kopecks: 3600_00, is_active: 0, generation: null },
    ]);

    // Повторное проведение и правка проведённого — запрещены.
    expect((await app.inject({ method: 'POST', url: `/api/admin/receipts/${created.id}/apply`, headers: admin })).statusCode).toBe(409);
    expect((await app.inject({ method: 'PUT', url: `/api/admin/receipts/${created.id}`, headers: admin, payload: { items } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: `/api/admin/receipts/${created.id}`, headers: admin })).statusCode).toBe(409);

    // Сопоставление запомнено: в следующей накладной строка сразу привяжется к созданному товару.
    const alias = db.prepare('SELECT product_id FROM product_aliases WHERE alias = ?').get('картридж тестовый платформер nintendo switch') as { product_id: number };
    expect(alias.product_id).toBe(applied.json().result.products[2].id);

    const list = (await app.inject({ method: 'GET', url: '/api/admin/receipts', headers: admin })).json();
    expect(list.receipts[0]).toMatchObject({ id: created.id, status: 'applied', itemsCount: 3, units: 6 });
  });

  it('ручное поступление и удаление черновика', async () => {
    const { app, product } = await makeApp();
    const p = product('Тест', 0);
    const created = (await app.inject({ method: 'POST', url: '/api/admin/receipts', headers: admin })).json().receipt;
    const item = { title: 'Тест', quantity: 2, unitCostKopecks: 100_00, action: 'add_stock', productId: p.id };
    const saved = await app.inject({ method: 'PUT', url: `/api/admin/receipts/${created.id}`, headers: admin, payload: { items: [item] } });
    expect(saved.json().receipt.items[0].product.stock).toBe(0);
    expect((await app.inject({ method: 'DELETE', url: `/api/admin/receipts/${created.id}`, headers: admin })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/admin/receipts/${created.id}`, headers: admin })).statusCode).toBe(404);
  });
});

describe('закупочная цена видна только администраторам', () => {
  it('публичные ответы не содержат закупочной цены', async () => {
    const { app, db, product } = await makeApp();
    const p = product('Секретная закупка', 3, 5000_00);
    db.prepare('UPDATE products SET purchase_price_kopecks = 3333 WHERE id = ?').run(p.id);

    for (const url of ['/api/products', `/api/products/${p.id}`]) {
      const body = (await app.inject({ method: 'GET', url, headers: { authorization: tma(777) } })).body;
      expect(body).not.toMatch(/purchase/i);
      expect(body).not.toContain('3333');
    }
    const cart = await app.inject({ method: 'POST', url: '/api/cart/check', payload: { items: [{ productId: p.id, quantity: 1 }] } });
    expect(cart.body).not.toMatch(/purchase|3333/i);

    const adminRes = (await app.inject({ method: 'GET', url: `/api/admin/products/${p.id}`, headers: admin })).json();
    expect(adminRes.product.purchasePriceKopecks).toBe(3333);
  });

  it('администратор меняет закупочную цену', async () => {
    const { app, product } = await makeApp();
    const p = product('Товар', 1);
    const r = await app.inject({ method: 'PATCH', url: `/api/admin/products/${p.id}`, headers: admin, payload: { purchasePriceKopecks: 700_00 } });
    expect(r.json().product.purchasePriceKopecks).toBe(700_00);
  });
});

describe('бот: приём накладных', () => {
  function fakeTelegram(file: Buffer) {
    const calls: { method: string; body: Record<string, unknown> }[] = [];
    const api: TelegramApi = {
      async call<T>(method: string, body: Record<string, unknown>) {
        calls.push({ method, body });
        return (method === 'getFile' ? { file_path: 'documents/file_1.pdf' } : { message_id: 1 }) as T;
      },
      async downloadFile() {
        return file;
      },
      async sendDocument() {},
    };
    return { api, calls };
  }
  const secret = { 'x-telegram-bot-api-secret-token': webhookSecret(BOT_TOKEN) };
  it.each([555, ADMIN_TG_ID])('бот открывает фильтры магазина для пользователя %s', async (id) => {
    const { api, calls } = fakeTelegram(SAMPLE_PDF);
    const { app } = await makeApp({ APP_URL: 'https://shop.example' }, api);
    await app.inject({ method: 'POST', url: '/api/telegram/webhook', headers: secret, payload: {
      update_id: 1, message: { message_id: 1, from: { id }, chat: { id, type: 'private' }, text: '/start' },
    } });
    const sent = calls.find(c => c.method === 'sendMessage')!;
    const keyboard = sent.body.reply_markup as { inline_keyboard: { text: string; web_app: { url: string } }[][] };
    const buttons = keyboard.inline_keyboard.flat();
    expect(buttons.find(b => b.text === 'PS3')?.web_app.url).toBe('https://shop.example/?platform=playstation&generation=PS3');
    expect(buttons.filter(b => b.text.includes('Switch')).map(b => b.text)).toEqual(['Nintendo Switch 2']);
    expect(buttons.filter(b => b.web_app.url.includes('productType='))).toHaveLength(7);
    expect(buttons.some(b => b.text === 'Поступления')).toBe(id === ADMIN_TG_ID);
    await app.close();
  });
  const docUpdate = (fromId: number, chatType = 'private', updateId = 1) => ({
    update_id: updateId,
    message: {
      message_id: 10,
      from: { id: fromId },
      chat: { id: fromId, type: chatType },
      document: { file_id: 'F1', file_name: 'nakl.pdf', mime_type: 'application/pdf', file_size: SAMPLE_PDF.length },
    },
  });

  it('без секрета — отказ', async () => {
    const { api } = fakeTelegram(SAMPLE_PDF);
    const { app } = await makeApp({}, api);
    const r = await app.inject({ method: 'POST', url: '/api/telegram/webhook', payload: docUpdate(ADMIN_TG_ID) });
    expect(r.statusCode).toBe(401);
  });

  it('администратор присылает PDF — создаётся черновик и приходит кнопка', async () => {
    const { api, calls } = fakeTelegram(SAMPLE_PDF);
    const { app, db } = await makeApp({ APP_URL: 'https://shop.example' }, api);
    const r = await app.inject({ method: 'POST', url: '/api/telegram/webhook', headers: secret, payload: docUpdate(ADMIN_TG_ID) });
    expect(r.statusCode).toBe(200);
    const row = db.prepare('SELECT id, source, created_by FROM supplier_receipts').get() as { id: number; source: string; created_by: string };
    expect(row).toMatchObject({ source: 'telegram', created_by: `admin:tg:${ADMIN_TG_ID}` });
    const sent = calls.find((c) => c.method === 'sendMessage')!;
    expect(sent.body.text).toMatch(/Поступление №\d+/);
    expect(JSON.stringify(sent.body.reply_markup)).toContain(`https://shop.example/admin/receipts/${row.id}`);

    // Повтор той же доставки от Telegram не обрабатывается второй раз.
    await app.inject({ method: 'POST', url: '/api/telegram/webhook', headers: secret, payload: docUpdate(ADMIN_TG_ID) });
    expect(calls.filter((c) => c.method === 'sendMessage')).toHaveLength(1);
  });

  it('покупатель не может загрузить накладную, группы игнорируются', async () => {
    const { api, calls } = fakeTelegram(SAMPLE_PDF);
    const { app, db } = await makeApp({}, api);
    await app.inject({ method: 'POST', url: '/api/telegram/webhook', headers: secret, payload: docUpdate(555, 'private', 1) });
    await app.inject({ method: 'POST', url: '/api/telegram/webhook', headers: secret, payload: docUpdate(ADMIN_TG_ID, 'group', 2) });
    expect((db.prepare('SELECT COUNT(*) AS c FROM supplier_receipts').get() as { c: number }).c).toBe(0);
    expect(calls.map((c) => c.method)).toEqual(['sendMessage']);
    expect(calls[0]!.body.text).toMatch(/только администраторам/);
  });
});
