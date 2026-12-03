import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createBackup, listBackups, msUntilNextRun } from '../src/services/backup.js';
import type { TelegramApi } from '../src/telegram/botApi.js';
import { webhookSecret } from '../src/telegram/botApi.js';
import { ADMIN_TG_ID, BOT_TOKEN, makeApp, orderBody, tma } from './helpers.js';

const admin = { authorization: tma(ADMIN_TG_ID, 'owner') };
const tick = () => new Promise((r) => setTimeout(r, 20));

function fakeTelegram() {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const docs: { chatId: number | string; filename: string; file: Buffer; caption: string }[] = [];
  const api: TelegramApi = {
    async call<T>(method: string, body: Record<string, unknown>) {
      calls.push({ method, body });
      return { message_id: 1 } as T;
    },
    async downloadFile() {
      return Buffer.alloc(0);
    },
    async sendDocument(chatId, file, filename, caption) {
      docs.push({ chatId, file, filename, caption });
    },
  };
  return { api, calls, docs };
}

async function titles(app: Awaited<ReturnType<typeof makeApp>>['app'], query: string): Promise<string[]> {
  const r = await app.inject({ method: 'GET', url: `/api/products?${query}` });
  return r.json().products.map((p: { title: string }) => p.title);
}

describe('умный поиск', () => {
  it('транслит, сокращения, опечатки, раскладка, ключевые слова', async () => {
    const { app, db, product } = await makeApp();
    product('Grand Theft Auto V', 2);
    product("Marvel's Spider-Man 2", 1);
    product('FIFA 23', 1);
    const witcher = product('Ведьмак 3: Дикая Охота', 1);
    db.prepare(`UPDATE products SET search_keywords = 'witcher' WHERE id = ?`).run(witcher.id);
    db.prepare(`UPDATE products SET platform = 'switch', generation = NULL WHERE title = 'FIFA 23'`).run();

    expect(await titles(app, 'q=' + encodeURIComponent('гта'))).toEqual(['Grand Theft Auto V']);
    expect(await titles(app, 'q=' + encodeURIComponent('фифа'))).toEqual(['FIFA 23']);
    expect(await titles(app, 'q=' + encodeURIComponent('spidr man'))).toEqual(["Marvel's Spider-Man 2"]);
    expect(await titles(app, 'q=' + encodeURIComponent('спайдермен'))).toEqual(["Marvel's Spider-Man 2"]);
    expect(await titles(app, 'q=' + encodeURIComponent('Цшесрук'))).toEqual(['Ведьмак 3: Дикая Охота']); // «Witcher» в русской раскладке
    expect(await titles(app, 'q=' + encodeURIComponent('игра fifa switch'))).toEqual(['FIFA 23']);
    expect(await titles(app, 'q=' + encodeURIComponent('fifa ps5'))).toEqual([]);
    expect(await titles(app, 'q=' + encodeURIComponent('тест'))).toEqual(['Ведьмак 3: Дикая Охота', 'FIFA 23', 'Grand Theft Auto V', "Marvel's Spider-Man 2"]); // жанр «Тест»
    expect(await titles(app, 'q=zzzz')).toEqual([]);
  });

  it('ключевые слова сохраняются из формы товара и не отдаются покупателям', async () => {
    const { app, product } = await makeApp();
    const p = product('Call of Duty: Modern Warfare III', 1);
    const body = {
      title: p.title, platform: 'playstation', generation: 'PS5', condition: 'new', priceKopecks: 100_00, stock: 1, searchKeywords: 'колда, cod',
    };
    const r = await app.inject({ method: 'PUT', url: `/api/admin/products/${p.id}`, headers: admin, payload: body });
    expect(r.json().product.searchKeywords).toBe('колда, cod');
    expect(await titles(app, 'q=' + encodeURIComponent('колда'))).toEqual([p.title]);
    const pub = await app.inject({ method: 'GET', url: `/api/products/${p.id}` });
    expect(pub.body).not.toMatch(/searchKeywords|колда/);
  });
});

describe('сортировка и новые поступления', () => {
  it('сортировка по цене и новизне, товары в наличии первыми', async () => {
    const { app, db, product } = await makeApp();
    const a = product('Альфа', 1, 300_00);
    const b = product('Бета', 1, 100_00);
    const c = product('Гамма', 0, 50_00);
    const d = product('Дельта', 1, 200_00);
    db.prepare('UPDATE products SET arrived_at = ? WHERE id = ?').run('2026-01-01T00:00:00.000Z', a.id);
    db.prepare('UPDATE products SET arrived_at = NULL WHERE id = ?').run(b.id);

    expect(await titles(app, 'sort=price_asc')).toEqual(['Бета', 'Дельта', 'Альфа', 'Гамма']);
    expect(await titles(app, 'sort=price_desc')).toEqual(['Альфа', 'Дельта', 'Бета', 'Гамма']);
    expect(await titles(app, 'sort=new')).toEqual(['Дельта', 'Альфа', 'Бета', 'Гамма']);
    expect(await titles(app, 'sort=unknown')).toEqual(['Альфа', 'Бета', 'Дельта', 'Гамма']);
    expect(await titles(app, 'q=' + encodeURIComponent('а') + '&sort=price_asc')).toHaveLength(0); // одна буква — слишком коротко
    void c;
    void d;
  });

  it('бейдж «новое поступление»: недавно созданные/пополненные и в наличии', async () => {
    const { app, db, product } = await makeApp();
    const fresh = product('Свежий', 2);
    const old = product('Старый', 2);
    const out = product('Закончился', 0);
    db.prepare('UPDATE products SET arrived_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', old.id);

    const list = (await app.inject({ method: 'GET', url: '/api/products' })).json().products as { id: number; isNew: boolean }[];
    const flag = (id: number) => list.find((p) => p.id === id)!.isNew;
    expect([flag(fresh.id), flag(old.id), flag(out.id)]).toEqual([true, false, false]);
    expect(await titles(app, 'newOnly=true&inStock=true')).toEqual(['Свежий']);

    // Пополнение по накладной снова делает товар «новым поступлением».
    const receipt = (await app.inject({ method: 'POST', url: '/api/admin/receipts', headers: admin })).json().receipt;
    await app.inject({
      method: 'PUT', url: `/api/admin/receipts/${receipt.id}`, headers: admin,
      payload: { items: [{ title: 'Старый', quantity: 1, unitCostKopecks: 50_00, action: 'add_stock', productId: old.id }] },
    });
    await app.inject({ method: 'POST', url: `/api/admin/receipts/${receipt.id}/apply`, headers: admin });
    expect((await app.inject({ method: 'GET', url: `/api/products/${old.id}` })).json().product.isNew).toBe(true);
  });
});

describe('уведомления покупателю о статусе', () => {
  it('бот пишет покупателю при оформлении и смене статуса', async () => {
    const { api, calls } = fakeTelegram();
    const { app, product } = await makeApp({ APP_URL: 'https://shop.example' }, api);
    const p = product('Игра', 3);
    const created = await app.inject({ method: 'POST', url: '/api/orders', headers: { authorization: tma(4242, 'buyer') }, payload: orderBody([{ productId: p.id, quantity: 1 }]) });
    const orderId = created.json().order.id;
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toMatchObject({ chat_id: 4242 });
    expect(String(calls[0]!.body.text)).toMatch(/принят/);
    expect(JSON.stringify(calls[0]!.body.reply_markup)).toContain('https://shop.example/orders');

    await app.inject({ method: 'POST', url: `/api/admin/orders/${orderId}/status`, headers: admin, payload: { status: 'confirmed', note: 'внутренняя заметка' } });
    await tick();
    expect(calls).toHaveLength(2);
    expect(String(calls[1]!.body.text)).toMatch(/подтверждён/);
    expect(String(calls[1]!.body.text)).toContain('@Opengamer555');
    expect(String(calls[1]!.body.text)).not.toContain('внутренняя заметка');
  });

  it('без согласия и без Telegram — не пишет', async () => {
    const { api, calls } = fakeTelegram();
    const { app, product } = await makeApp({}, api);
    const p = product('Игра', 5);
    const r1 = await app.inject({ method: 'POST', url: '/api/orders', headers: { authorization: tma(4343) }, payload: orderBody([{ productId: p.id, quantity: 1 }], { notifyStatus: false }) });
    const r2 = await app.inject({ method: 'POST', url: '/api/orders', payload: orderBody([{ productId: p.id, quantity: 1 }]) });
    await app.inject({ method: 'POST', url: `/api/admin/orders/${r1.json().order.id}/status`, headers: admin, payload: { status: 'cancelled' } });
    await app.inject({ method: 'POST', url: `/api/admin/orders/${r2.json().order.id}/status`, headers: admin, payload: { status: 'cancelled' } });
    await tick();
    expect(calls).toHaveLength(0);
  });
});

describe('резервные копии', () => {
  it('копия — сжатая рабочая база SQLite; хранятся последние N', async () => {
    const { db } = await makeApp();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-test-'));
    for (let i = 0; i < 4; i++) await createBackup(db, dir, 3, new Date(Date.UTC(2026, 11, 1 + i, 1)));
    const files = await listBackups(dir);
    expect(files).toEqual(['shop-backup-2026-12-02_0400.db.gz', 'shop-backup-2026-12-03_0400.db.gz', 'shop-backup-2026-12-04_0400.db.gz']);
    const raw = zlib.gunzipSync(fs.readFileSync(path.join(dir, files[2]!)));
    expect(raw.subarray(0, 15).toString()).toBe('SQLite format 3');
  });

  it('время следующей копии — по Москве', () => {
    // 00:30 UTC = 03:30 МСК → до 04:00 МСК полчаса
    expect(msUntilNextRun(new Date('2026-12-03T00:30:00Z'), 4)).toBe(30 * 60_000);
    // 02:00 UTC = 05:00 МСК → следующая копия завтра в 04:00
    expect(msUntilNextRun(new Date('2026-12-03T02:00:00Z'), 4)).toBe(23 * 3_600_000);
  });

  it('команда /backup у бота — копия приходит администратору', async () => {
    const { api, docs } = fakeTelegram();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-bot-'));
    const { app } = await makeApp({ BACKUPS_DIR: dir }, api);
    const secret = { 'x-telegram-bot-api-secret-token': webhookSecret(BOT_TOKEN) };
    const upd = (from: number, id: number) => ({ update_id: id, message: { message_id: 1, from: { id: from }, chat: { id: from, type: 'private' }, text: '/backup' } });

    await app.inject({ method: 'POST', url: '/api/telegram/webhook', headers: secret, payload: upd(555, 1) });
    expect(docs).toHaveLength(0); // покупателю — нельзя

    await app.inject({ method: 'POST', url: '/api/telegram/webhook', headers: secret, payload: upd(ADMIN_TG_ID, 2) });
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ chatId: ADMIN_TG_ID });
    expect(docs[0]!.filename).toMatch(/^shop-backup-.*\.db\.gz$/);
    expect(docs[0]!.caption).toMatch(/Резервная копия/);
  });
});
