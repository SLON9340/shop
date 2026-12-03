import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { migrate, openDatabase, type DB } from './db.js';
import { createProduct, type ProductInput } from './services/products.js';

/**
 * ТЕСТОВЫЕ ДАННЫЕ. Названия вымышленные, цены и остатки — произвольные значения для проверки интерфейса.
 * Все товары помечены is_demo = 1 и префиксом «ТЕСТ ·» в названии.
 * Удалить их: `npm run demo:remove` (удаляются только тестовые товары без заказов) или через админку.
 */
export const DEMO_PRODUCTS: ProductInput[] = [
  {
    title: 'ТЕСТ · Гоночная игра A',
    platform: 'playstation',
    generation: 'PS5',
    genreName: 'Гонки',
    condition: 'new',
    priceKopecks: 499_000,
    stock: 5,
    description: 'Тестовый товар для проверки интерфейса. Не является реальным предложением.',
    imageUrl: null,
    isActive: true,
  },
  {
    title: 'ТЕСТ · Приключенческая игра B',
    platform: 'playstation',
    generation: 'PS4',
    genreName: 'Приключения',
    condition: 'used',
    priceKopecks: 199_000,
    stock: 1,
    description: 'Тестовый товар: последний экземпляр — удобно проверять защиту от двойного заказа.',
    imageUrl: null,
    isActive: true,
  },
  {
    title: 'ТЕСТ · Ролевая игра C',
    platform: 'playstation',
    generation: 'PS5',
    genreName: 'Ролевые',
    condition: 'used',
    priceKopecks: 299_050,
    stock: 2,
    description: 'Тестовый товар с ценой в копейках (2 990,50 ₽) для проверки округления.',
    imageUrl: null,
    isActive: true,
  },
  {
    title: 'ТЕСТ · Спортивный симулятор D',
    platform: 'playstation',
    generation: 'PS4',
    genreName: 'Спорт',
    condition: 'new',
    priceKopecks: 349_000,
    stock: 0,
    description: 'Тестовый товар, которого нет в наличии.',
    imageUrl: null,
    isActive: true,
  },
  {
    title: 'ТЕСТ · Платформер E',
    platform: 'switch',
    generation: null,
    genreName: 'Платформеры',
    condition: 'new',
    priceKopecks: 459_000,
    stock: 7,
    description: 'Тестовый товар для Nintendo Switch 2.',
    imageUrl: null,
    isActive: true,
  },
  {
    title: 'ТЕСТ · Головоломка F',
    platform: 'switch',
    generation: null,
    genreName: 'Головоломки',
    condition: 'used',
    priceKopecks: 150_000,
    stock: 3,
    description: 'Тестовый товар для Nintendo Switch 2, б/у.',
    imageUrl: null,
    isActive: true,
  },
  {
    title: 'ТЕСТ · Ролевая игра G',
    platform: 'switch',
    generation: null,
    genreName: 'Ролевые',
    condition: 'new',
    priceKopecks: 529_000,
    stock: 2,
    description: 'Тестовый товар с низким остатком — для проверки предупреждения в админке.',
    imageUrl: null,
    isActive: true,
  },
  {
    title: 'ТЕСТ · Экшен H',
    platform: 'playstation',
    generation: 'PS5',
    genreName: 'Экшен',
    condition: 'new',
    priceKopecks: 599_000,
    stock: 10,
    description: 'Тестовый товар. Замените тестовые позиции реальными через панель администратора.',
    imageUrl: null,
    isActive: true,
  },
];

export function seedDemoIfEmpty(db: DB): number {
  const { c } = db.prepare('SELECT COUNT(*) AS c FROM products').get() as { c: number };
  if (c > 0) return 0;
  for (const p of DEMO_PRODUCTS) createProduct(db, { ...p, isDemo: true });
  return DEMO_PRODUCTS.length;
}

export function removeDemo(db: DB): { deleted: number; hidden: number } {
  return db.transaction(() => {
    const deleted = db
      .prepare('DELETE FROM products WHERE is_demo = 1 AND id NOT IN (SELECT product_id FROM order_items)')
      .run().changes;
    const hidden = db
      .prepare(
        `UPDATE products SET is_active = 0, deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE is_demo = 1 AND deleted_at IS NULL`,
      )
      .run().changes;
    return { deleted, hidden };
  })();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const config = loadConfig();
  const db = openDatabase(config.databasePath);
  migrate(db);
  if (process.argv.includes('--remove')) {
    const r = removeDemo(db);
    console.log(`Тестовые товары: удалено ${r.deleted}, скрыто (есть в заказах) ${r.hidden}`);
  } else {
    const n = seedDemoIfEmpty(db);
    console.log(n ? `Добавлено тестовых товаров: ${n}` : 'В базе уже есть товары — тестовые данные не добавлены');
  }
  db.close();
}
