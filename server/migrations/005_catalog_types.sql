-- Rebuild the generation constraints, preserving IDs and autoincrement high-water marks.
CREATE TEMP TABLE saved_catalog_sequences AS SELECT * FROM sqlite_sequence WHERE name IN ('products', 'supplier_receipt_items');

CREATE TABLE products_next (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  title          TEXT    NOT NULL,
  title_search   TEXT    NOT NULL,              -- нормализованное название для поиска (нижний регистр, ё→е)
  platform       TEXT    NOT NULL CHECK (platform IN ('playstation', 'switch')),
  generation     TEXT    CHECK (generation IN ('PS3', 'PS4', 'PS5')),
  genre_id       INTEGER REFERENCES genres(id) ON DELETE SET NULL,
  condition      TEXT    NOT NULL CHECK (condition IN ('new', 'used')),
  price_kopecks  INTEGER NOT NULL CHECK (price_kopecks >= 0),
  stock          INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  description    TEXT    NOT NULL DEFAULT '',
  image_url      TEXT,
  is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),  -- показывать ли в каталоге
  is_demo        INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),    -- тестовые данные
  deleted_at     TEXT,                                                    -- мягкое удаление (товар есть в заказах)
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  purchase_price_kopecks INTEGER CHECK (purchase_price_kopecks IS NULL OR purchase_price_kopecks >= 0),
  arrived_at TEXT,
  search_keywords TEXT NOT NULL DEFAULT '',
  product_type TEXT NOT NULL DEFAULT 'game' CHECK (product_type IN ('game', 'console', 'controller', 'charger', 'accessory', 'psn', 'ps_plus')),
  CHECK (platform = 'playstation' OR product_type NOT IN ('psn', 'ps_plus')),
  CHECK ((platform = 'playstation' AND (generation IS NOT NULL OR product_type NOT IN ('game','console'))) OR (platform = 'switch' AND generation IS NULL))
);
INSERT INTO products_next (id, title, title_search, platform, generation, genre_id, condition, price_kopecks, stock, description, image_url, is_active, is_demo, deleted_at, created_at, updated_at, purchase_price_kopecks, arrived_at, search_keywords) SELECT id, title, title_search, platform, generation, genre_id, condition, price_kopecks, stock, description, image_url, is_active, is_demo, deleted_at, created_at, updated_at, purchase_price_kopecks, arrived_at, search_keywords FROM products;
DROP TABLE products;
ALTER TABLE products_next RENAME TO products;
CREATE INDEX idx_products_catalog ON products (deleted_at, is_active, platform, generation);
CREATE INDEX idx_products_genre ON products (genre_id);
CREATE INDEX idx_products_arrived ON products (arrived_at);

CREATE TABLE supplier_receipt_items_next (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_id            INTEGER NOT NULL REFERENCES supplier_receipts(id) ON DELETE CASCADE,
  position              INTEGER NOT NULL,
  raw_text              TEXT NOT NULL DEFAULT '',     -- строка накладной как есть
  source_title          TEXT NOT NULL DEFAULT '',     -- распознанное название (для запоминания сопоставления)
  title                 TEXT NOT NULL,
  quantity              INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost_kopecks     INTEGER NOT NULL CHECK (unit_cost_kopecks >= 0),   -- закупочная цена за штуку
  action                TEXT NOT NULL CHECK (action IN ('add_stock', 'create', 'skip')),
  product_id            INTEGER REFERENCES products(id) ON DELETE SET NULL,
  suggested_product_id  INTEGER REFERENCES products(id) ON DELETE SET NULL,
  match_kind            TEXT NOT NULL DEFAULT 'none' CHECK (match_kind IN ('alias', 'exact', 'similar', 'none', 'manual')),
  platform              TEXT CHECK (platform IN ('playstation', 'switch')),
  generation            TEXT CHECK (generation IN ('PS3', 'PS4', 'PS5')),
  condition             TEXT NOT NULL DEFAULT 'new' CHECK (condition IN ('new', 'used')),
  genre_name            TEXT,
  sale_price_kopecks    INTEGER CHECK (sale_price_kopecks IS NULL OR sale_price_kopecks >= 0),
  image_url             TEXT,
  publish               INTEGER NOT NULL DEFAULT 1 CHECK (publish IN (0, 1)),
  product_type          TEXT NOT NULL DEFAULT 'game' CHECK (product_type IN ('game', 'console', 'controller', 'charger', 'accessory', 'psn', 'ps_plus'))
);
INSERT INTO supplier_receipt_items_next (id, receipt_id, position, raw_text, source_title, title, quantity, unit_cost_kopecks, action, product_id, suggested_product_id, match_kind, platform, generation, condition, genre_name, sale_price_kopecks, image_url, publish) SELECT id, receipt_id, position, raw_text, source_title, title, quantity, unit_cost_kopecks, action, product_id, suggested_product_id, match_kind, platform, generation, condition, genre_name, sale_price_kopecks, image_url, publish FROM supplier_receipt_items;
DROP TABLE supplier_receipt_items;
ALTER TABLE supplier_receipt_items_next RENAME TO supplier_receipt_items;
CREATE INDEX idx_receipt_items_receipt ON supplier_receipt_items (receipt_id, position);
UPDATE sqlite_sequence SET seq = MAX(seq, COALESCE((SELECT s.seq FROM saved_catalog_sequences s WHERE s.name=sqlite_sequence.name),0)) WHERE name IN ('products','supplier_receipt_items');
DROP TABLE saved_catalog_sequences;
CREATE INDEX idx_products_type ON products(product_type);
