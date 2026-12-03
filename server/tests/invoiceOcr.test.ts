import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getReceipt } from '../src/services/receipts.js';
import { migrate, openDatabase } from '../src/db.js';
import { webhookSecret, type TelegramApi } from '../src/telegram/botApi.js';
import { ADMIN_TG_ID, BOT_TOKEN, makeApp, stockOf, tma } from './helpers.js';

const env = { YANDEX_VISION_API_KEY: 'test-only', YANDEX_FOLDER_ID: 'test-folder' };
const admin = { authorization: tma(ADMIN_TG_ID) };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const second = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const sample = new URL('./fixtures/invoice-sample.pdf', import.meta.url);

function table(rows: string[][]) {
  const cells = rows.flatMap((row, i) => row.map((text, j) => ({ rowIndex: String(i), columnIndex: String(j), text })));
  return Response.json({ result: { textAnnotation: { tables: [{ cells: cells.reverse() }] } } });
}

async function upload(app: Awaited<ReturnType<typeof makeApp>>['app'], files: Buffer[], headers = admin, mode = 'invoice') {
  const form = new FormData();
  files.forEach((f, i) => form.append('file', new Blob([new Uint8Array(f)]), 'page-' + i));
  const body = new Response(form);
  return app.inject({ method: 'POST', url: '/api/admin/receipts/upload?mode=' + mode, headers: { ...headers, 'content-type': body.headers.get('content-type')! }, payload: Buffer.from(await body.arrayBuffer()) });
}

const cleanups: (() => Promise<void>)[] = [];
async function setup(config = {}, telegram: TelegramApi | null = null) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opengamer-ocr-'));
  const ctx = await makeApp({ RECEIPTS_DIR: dir, ...config }, telegram);
  cleanups.push(async () => { await ctx.app.close(); ctx.db.close(); await fs.rm(dir, { recursive: true, force: true }); });
  return ctx;
}
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe('импорт OCR в поступления', () => {
  it('миграция поверх старой базы сохраняет черновики и проведённые PDF', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opengamer-migrations-'));
    const db = openDatabase(':memory:');
    try {
      const source = new URL('../migrations/', import.meta.url);
      for (const name of (await fs.readdir(source)).filter(f => /^00[123]_/.test(f))) {
        await fs.copyFile(new URL(name, source), path.join(dir, name));
      }
      expect(migrate(db, dir)).toHaveLength(3);
      db.exec(`INSERT INTO supplier_receipts(source, status, file_name, file_sha256, created_by)
        VALUES ('upload', 'draft', 'draft.pdf', 'a', 'admin'), ('telegram', 'applied', 'applied.pdf', 'b', 'admin')`);
      const old = db.prepare('SELECT * FROM supplier_receipts ORDER BY id').all();
      expect(migrate(db)).toContain('004_invoice_albums.sql');
      expect(migrate(db)).toEqual([]);
      expect(db.prepare('SELECT * FROM supplier_receipts ORDER BY id').all()).toEqual(old);
    } finally {
      db.close();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('JPEG без таблицы разбирается по координатам слов в прямом ответе REST', async () => {
    const { app, db } = await setup(env);
    const jpeg = await fs.readFile(new URL('./fixtures/ocr-page.jpg', import.meta.url));
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      expect(JSON.parse(String(init.body))).toMatchObject({ mimeType: 'JPEG', content: jpeg.toString('base64') });
      const words = ['Диск', 'PS5', '2', '15', '30'].map((text, i) => {
        const x = [0, 17, 200, 300, 400][i]!;
        return { text, boundingBox: { vertices: [{ x: String(x), y: '0' }, { x: String(x + 15), y: '10' }] } };
      });
      return Response.json({ textAnnotation: { blocks: [{ lines: [{ words }] }] } });
    }));
    const res = await upload(app, [jpeg]);
    expect(res.statusCode).toBe(201);
    expect(getReceipt(db, res.json().result.id)?.items[0]).toMatchObject({ title: 'Диск PS5', quantity: 2, unitCostKopecks: 1500 });
  });

  it('две фотографии дают один редактируемый черновик, закрытый оригинал и прежнее проведение', async () => {
    const { app, db, product } = await setup(env);
    const game = product('Тестовая гонка', 5);
    const spy = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://ai.api.cloud.yandex.net/ocr/v1/recognizeText');
      expect(init.headers).toMatchObject({ Authorization: 'Api-Key test-only', 'x-folder-id': 'test-folder' });
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({ mimeType: 'PNG', model: 'table', languageCodes: ['ru', 'en'] });
      const rows = [['Тестовая гонка PS5', '2', '250,50', '501,00']];
      if (body.content === second.toString('base64')) rows[0] = ['Тестовая гонка PS5', '1', '250,50', '250,50'];
      return table(rows);
    });
    vi.stubGlobal('fetch', spy);
    const result = await upload(app, [png, second]);
    expect(result.statusCode).toBe(201);
    const id = result.json().result.id;
    const draft = getReceipt(db, id)!;
    expect(draft.status).toBe('draft');
    expect(draft.items.map(i => [i.quantity, i.unitCostKopecks, i.productId])).toEqual([[2, 25050, game.id], [1, 25050, game.id]]);
    expect(stockOf(db, game.id)).toBe(5);
    const fileUrl = '/api/admin/receipts/' + id + '/file';
    expect((await app.inject({ url: fileUrl })).statusCode).toBe(401);
    const file = await app.inject({ url: fileUrl, headers: admin });
    expect((await PDFDocument.load(file.rawPayload)).getPageCount()).toBe(2);
    expect((await upload(app, [png, second])).json().result).toMatchObject({ duplicate: true, id });
    expect(spy).toHaveBeenCalledTimes(2);
    expect((await app.inject({ method: 'POST', url: '/api/admin/receipts/' + id + '/apply', headers: admin })).statusCode).toBe(200);
    expect(stockOf(db, game.id)).toBe(8);
  });

  it('ключ необязателен для текстового PDF и прежнего ручного разбора скана', async () => {
    const { app } = await setup();
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    expect((await upload(app, [png])).json().error.code).toBe('OCR_DISABLED');
    expect((await upload(app, [await fs.readFile(sample)])).json().result.itemsCount).toBe(3);
    const doc = await PDFDocument.create();
    doc.addPage();
    const scan = (await upload(app, [Buffer.from(await doc.save())])).json().result;
    expect(scan).toMatchObject({ status: 'draft', itemsCount: 0 });
    expect(scan.warnings.join(' ')).toContain('скан');
    expect(spy).not.toHaveBeenCalled();
  });

  it('смешанный PDF сохраняет текстовые позиции и отправляет сканированные страницы по одной', async () => {
    const { app } = await setup(env);
    const doc = await PDFDocument.load(await fs.readFile(sample));
    const img = await doc.embedPng(png);
    doc.addPage().drawImage(img);
    const numbered = doc.addPage();
    numbered.drawImage(img);
    numbered.drawText('Page 3');
    const spy = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(body.mimeType).toBe('application/pdf');
      expect((await PDFDocument.load(Buffer.from(body.content, 'base64'))).getPageCount()).toBe(1);
      return table([['Страница PS5', '2', '10', '20']]);
    });
    vi.stubGlobal('fetch', spy);
    const res = await upload(app, [Buffer.from(await doc.save())]);
    expect(res.json().result.itemsCount).toBe(5);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('показывает сомнительные значения по заголовкам и строку с нечитаемым количеством', async () => {
    const { app, db } = await setup(env);
    vi.stubGlobal('fetch', vi.fn(async () => table([
      ['Наименование', 'Количество', 'Цена', 'Сумма'],
      ['Игра PS5', '3', '149,99', '???'],
      ['Повреждённая строка', '?', '20', '60'],
    ])));
    const res = (await upload(app, [png])).json().result;
    expect(getReceipt(db, res.id)?.items[0]).toMatchObject({ title: 'Игра PS5', quantity: 3, unitCostKopecks: 14999 });
    expect(res.warnings.join(' ')).toMatch(/стр. 1.*Игра PS5.*Сумма строки не подтверждена/);
    expect(res.warnings.join(' ')).toContain('Повреждённая строка');
  });

  it('ограничивает доступ, формат, число страниц и мегапиксели до обращения к OCR', async () => {
    const { app } = await setup(env);
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    expect((await upload(app, [png], { authorization: tma(99) })).statusCode).toBe(403);
    expect((await upload(app, [Buffer.from('not an image')])).statusCode).toBe(415);
    expect((await upload(app, [png, Buffer.from('%PDF-1.7')])).statusCode).toBe(400);
    expect((await upload(app, Array(11).fill(png))).statusCode).toBe(413);
    const large = Buffer.from(png);
    large.writeUInt32BE(25_000_000, 16);
    expect((await upload(app, [large])).statusCode).toBe(413);
    expect(spy).not.toHaveBeenCalled();
  });

  it('ошибка второй страницы не оставляет частичный черновик, файлы и закупку', async () => {
    const { app, db, config } = await setup(env);
    const spy = vi.fn().mockResolvedValueOnce(table([['Игра PS5', '1', '500', '500']]))
      .mockResolvedValueOnce(new Response('provider debug text', { status: 429 }));
    vi.stubGlobal('fetch', spy);
    const res = await upload(app, [png, second]);
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toContain('provider debug text');
    expect(db.prepare('SELECT id FROM supplier_receipts').all()).toEqual([]);
    expect(await fs.readdir(config.receiptsDir)).toEqual([]);
  });

  it('параллельные загрузки возвращают один черновик и сохраняют один файл', async () => {
    const { app, config } = await setup(env);
    vi.stubGlobal('fetch', vi.fn(async () => table([['Игра PS5', '2', '15', '30']])));
    const results = await Promise.all([upload(app, [png]), upload(app, [png])]);
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 201]);
    expect(new Set(results.map(r => r.json().result.id)).size).toBe(1);
    expect(await fs.readdir(config.receiptsDir)).toHaveLength(1);
  });

  it('бот собирает доставленные вразнобой страницы по message_id, изолирует альбомы и проверяет комплект', async () => {
    const downloads: string[] = [];
    const api: TelegramApi = {
      async call<T>(method: string, body: Record<string, unknown>) {
        return (method === 'getFile' ? { file_path: body.file_id } : {}) as T;
      },
      async downloadFile(file) { downloads.push(file); return file === 'first' ? png : second; },
      async sendDocument() {},
    };
    const { app, db } = await setup(env, api);
    vi.stubGlobal('fetch', vi.fn(async () => table([['Игра PS5', '2', '15', '30']])));
    let update = 0;
    async function send(id: number, message: object, user = ADMIN_TG_ID) {
      return app.inject({ method: 'POST', url: '/api/telegram/webhook',
        headers: { 'x-telegram-bot-api-secret-token': webhookSecret(BOT_TOKEN) },
        payload: { update_id: ++update, message: { from: { id: user }, chat: { id: user, type: 'private' }, message_id: id, ...message } } });
    }
    const photo = (id: string, group?: string) => ({ media_group_id: group, photo: [
      { file_id: id, width: 500, height: 600 }, { file_id: 'thumbnail', width: 10, height: 10 },
    ] });
    const answer = { reply_to_message: { text: 'Альбом №12. Сколько в нём страниц накладной?' }, text: '2' };
    await send(12, photo('second', 'album1'));
    await send(13, photo('unrelated', 'album2'));
    await send(14, answer);
    await send(11, photo('first', 'album1'));
    await send(11, photo('first', 'album1'));
    await send(15, photo('private', 'album1'), 123);
    expect(downloads).toEqual([]);
    await send(16, answer);
    expect(downloads).toEqual(['first', 'second']);
    expect(getReceipt(db, 1)).toMatchObject({ status: 'draft', source: 'telegram', items: [{ quantity: 2 }, { quantity: 2 }] });
    await send(17, answer);
    expect(db.prepare('SELECT id FROM supplier_receipts').all()).toHaveLength(1);
    await send(18, photo('first'));
    expect(getReceipt(db, 2)?.items).toHaveLength(1);
  });
});

describe('поступление по фотографиям дисков', () => {
  it('обложка и стопка обрабатываются отдельно, для проведения требуется закупочная цена', async () => {
    const { app, db, product } = await setup(env);
    const game = product('Sackboy', 4);
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      expect(JSON.parse(String(init.body)).model).toBe('page');
      const labels = [['PS5', 'Sackboy'], ['PS5', 'Other Game']];
      const lines = labels.map((row, i) => ({ words: row.map((text, j) => ({
        text, boundingBox: { vertices: [{ x: j * 100, y: i * 60 }, { x: j * 100 + 50, y: i * 60 + (i ? 6 : 30) }] },
      })) }));
      return Response.json({ result: { textAnnotation: { blocks: [{ lines }] } } });
    }));
    const cover = await upload(app, [png], admin, 'cover');
    expect(cover.statusCode).toBe(201);
    const id = cover.json().result.id;
    expect(getReceipt(db, id)?.items).toMatchObject([{ title: 'Sackboy', quantity: 1, generation: 'PS5', unitCostKopecks: 0, productId: game.id }]);
    expect((await app.inject({ method: 'POST', url: '/api/admin/receipts/' + id + '/apply', headers: admin })).statusCode).toBe(400);
    expect(stockOf(db, game.id)).toBe(4);
    const stack = await upload(app, [png], admin, 'stack');
    expect(stack.statusCode).toBe(201);
    expect(getReceipt(db, stack.json().result.id)?.items.map(i => i.title)).toEqual(['Sackboy', 'Other Game']);
    expect((await upload(app, [png], admin, 'stack')).json().result.duplicate).toBe(true);
  });
});

it('смешанная стопка: получает пять позиций, определяет Switch по значку и восстанавливает PS-издания по кодам', async () => {
  const { app, db } = await setup(env);
  const bytes = await fs.readFile(new URL('./fixtures/switch2-spine-badge.png', import.meta.url));
  const rows: [number, [number, string][]][] = [
    [10, [[90, 'Metaphor:'], [196, 'ReFantazio'], [560, 'ATLUS']]],
    [65, [[16, 'P.J.S.'], [210, 'OVERCOOKED!'], [380, 'Tak'], [597, 'PPSA'], [606, '01528']]],
    [125, [[16, 'PJA'], [211, 'CALLOLLY'], [376, 'ADVANCED'], [474, 'WARFARE'], [592, 'CUSA'], [602, '00851']]],
    [178, [[16, 'PJS.'], [265, 'WALKING'], [350, 'STREETS'], [400, 'SURVIVAL'], [520, 'PlayStation'], [591, 'PPSA'], [603, '38650']]],
    [239, [[16, 'PSA'], [210, 'THE'], [259, 'LONG'], [320, 'DARK'], [596, 'CUSA'], [609, '13010']]],
  ];
  const lines = rows.map(([y, words]) => ({ words: words.map(([x, text]) => ({
    text, boundingBox: { vertices: [{ x, y }, { x: x + 24, y: y + 18 }] },
  })) }));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ textAnnotation: { width: 640, height: 276, blocks: [{ lines }] } })));
  const response = await upload(app, [bytes], admin, 'stack');
  expect(response.statusCode).toBe(201);
  expect(getReceipt(db, response.json().result.id)?.items.map(i => [i.title, i.platform, i.generation])).toEqual([
    ['Metaphor: ReFantazio', 'switch', null],
    ['Overcooked! All You Can Eat', 'playstation', 'PS5'],
    ['Call of Duty: Advanced Warfare', 'playstation', 'PS4'],
    ['The Walking Dead: Streets of Survival Deluxe Edition', 'playstation', 'PS5'],
    ['The Long Dark', 'playstation', 'PS4'],
  ]);
});

it('использует название подтверждённого товара при следующем импорте того же кода', async () => {
  const { app, db } = await setup(env);
  const words = (title: string) => [title, 'CUSA98765'].map((text, i) => ({
    text, boundingBox: { vertices: [{ x: 100 + i * 400, y: 10 }, { x: 180 + i * 400, y: 50 }] },
  }));
  let title = 'Road Raccr';
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ textAnnotation: { blocks: [{ lines: [{ words: words(title) }] }] } })));
  const first = await upload(app, [png], admin, 'stack');
  const id = first.json().result.id;
  db.prepare('UPDATE supplier_receipt_items SET title = ?, sale_price_kopecks = 20000, unit_cost_kopecks = 10000 WHERE receipt_id = ?')
    .run('Road Racer', id);
  expect((await app.inject({ method: 'POST', url: '/api/admin/receipts/' + id + '/apply', headers: admin })).statusCode).toBe(200);
  title = 'Roacl Racer';
  const next = await upload(app, [second], admin, 'stack');
  expect(getReceipt(db, next.json().result.id)?.items[0]).toMatchObject({ title: 'Road Racer', action: 'add_stock', sourceTitle: 'Roacl Racer' });
});
