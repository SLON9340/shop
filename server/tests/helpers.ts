import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { migrate, openDatabase } from '../src/db.js';
import { createProduct } from '../src/services/products.js';
import type { TelegramApi } from '../src/telegram/botApi.js';
import { signInitData } from '../src/telegram/initData.js';

export const BOT_TOKEN = '123456:TEST_TOKEN_NOT_REAL';
export const ADMIN_TG_ID = 1001;
export const ADMIN_PASSWORD = 'test-admin-password-123';

export function tma(userId: number, username = 'buyer', authDate = Math.floor(Date.now() / 1000)): string {
  return (
    'tma ' +
    signInitData(
      {
        auth_date: String(authDate),
        query_id: 'AAE-test',
        user: JSON.stringify({ id: userId, first_name: 'Тест', username }),
      },
      BOT_TOKEN,
    )
  );
}

export async function makeApp(env: Record<string, string> = {}, telegram: TelegramApi | null = null) {
  const config = loadConfig({
    DATABASE_URL: ':memory:',
    UPLOAD_DIR: path.join(os.tmpdir(), `gameshop-test-uploads-${process.pid}`),
    RECEIPTS_DIR: path.join(os.tmpdir(), `gameshop-test-receipts-${process.pid}`),
    WEB_DIST_DIR: '/nonexistent',
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    ADMIN_TELEGRAM_IDS: String(ADMIN_TG_ID),
    ADMIN_PASSWORD,
    SESSION_SECRET: 'x'.repeat(40),
    ...env,
  });
  const db = openDatabase(':memory:');
  migrate(db);
  const sent: string[] = [];
  const app = await buildApp({ config, db, logger: false, telegram, notifier: { send: async (t) => void sent.push(t) } });
  const product = (title: string, stock: number, priceKopecks = 100_00) =>
    createProduct(db, {
      title,
      platform: 'playstation',
      generation: 'PS5',
      genreName: 'Тест',
      condition: 'new',
      priceKopecks,
      stock,
      description: '',
      imageUrl: null,
      isActive: true,
    });
  return { app, db, config, sent, product };
}

export function orderBody(items: { productId: number; quantity: number }[], extra: Record<string, unknown> = {}) {
  return {
    clientRequestId: crypto.randomUUID(),
    items,
    customerName: 'Иван',
    contact: '@ivan_test',
    deliveryMethod: 'pickup',
    comment: '',
    ...extra,
  };
}

export function stockOf(db: ReturnType<typeof openDatabase>, id: number): number {
  return (db.prepare('SELECT stock FROM products WHERE id = ?').get(id) as { stock: number }).stock;
}
