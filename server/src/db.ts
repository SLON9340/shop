import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

export type DB = Database.Database;

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');

export function openDatabase(databasePath: string): DB {
  if (databasePath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
  }
  const db = new Database(databasePath);
  db.pragma('journal_mode = WAL'); // читатели не блокируют писателя
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000'); // ждать блокировку, а не падать сразу
  db.pragma('synchronous = NORMAL');
  return db;
}

/** Применяет SQL-миграции из каталога migrations/ по порядку имён. Каждая — в своей транзакции. */
export function migrate(db: DB, dir = MIGRATIONS_DIR): string[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`);
  const applied = new Set(
    db.prepare('SELECT name FROM schema_migrations').all().map((r) => (r as { name: string }).name),
  );
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const done: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    const rebuild = file === '005_catalog_types.sql' || file === '012_ssd_category.sql';
    if (rebuild) db.pragma('foreign_keys = OFF');
    try {
      const changed = db.transaction(() => {
        if (db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(file)) return false;
        db.exec(sql);
        if (rebuild && db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Нарушена целостность ссылок при миграции каталога');
        db.prepare('INSERT INTO schema_migrations (name) VALUES (?)').run(file);
        return true;
      }).immediate();
      if (changed) done.push(file);
    } finally {
      if (rebuild) db.pragma('foreign_keys = ON');
    }
  }
  return done;
}

/** Нормализация строки для регистронезависимого поиска по кириллице (SQLite LIKE понимает только ASCII). */
export function normalizeSearch(s: string): string {
  return s.toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
}

/** Экранирует спецсимволы LIKE. Используется вместе с ESCAPE '\\'. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => '\\' + c);
}
