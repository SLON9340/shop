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
  product_type TEXT NOT NULL DEFAULT 'game' CHECK (product_type IN ('game', 'console', 'controller', 'charger', 'ssd', 'accessory', 'psn', 'ps_plus')), console_details TEXT NOT NULL DEFAULT '{}', sku TEXT COLLATE NOCASE, original_price_kopecks INTEGER
  CHECK (original_price_kopecks IS NULL OR original_price_kopecks > price_kopecks),
  CHECK (platform = 'playstation' OR product_type NOT IN ('psn', 'ps_plus')),
  CHECK ((platform = 'playstation' AND (generation IS NOT NULL OR product_type NOT IN ('game','console'))) OR (platform = 'switch' AND generation IS NULL))
);
INSERT INTO products_next SELECT * FROM products;
UPDATE sqlite_sequence SET seq=max(seq,coalesce((SELECT seq FROM sqlite_sequence WHERE name='products'),0)) WHERE name='products_next';
DROP VIEW bundle_stock;
DROP TABLE products;
ALTER TABLE products_next RENAME TO products;
CREATE VIEW bundle_stock AS SELECT b.bundle_id, min(CASE WHEN p.is_active AND p.deleted_at IS NULL THEN p.stock/b.quantity ELSE 0 END) AS available
FROM bundle_parts b JOIN products p ON p.id=b.part_id GROUP BY b.bundle_id;
CREATE TRIGGER products_default_sku AFTER INSERT ON products WHEN NEW.sku IS NULL
BEGIN
  UPDATE products SET sku = 'OG-' || NEW.id WHERE id = NEW.id;
END;
CREATE TRIGGER refresh_bundle_stock AFTER UPDATE OF stock,is_active,deleted_at ON products
BEGIN
 UPDATE products SET stock=(SELECT available FROM bundle_stock WHERE bundle_id=products.id)
 WHERE id IN (SELECT bundle_id FROM bundle_parts WHERE part_id=NEW.id OR bundle_id=NEW.id)
 AND stock<>(SELECT available FROM bundle_stock WHERE bundle_id=products.id);
END;
CREATE INDEX idx_products_catalog ON products (deleted_at, is_active, platform, generation);
CREATE INDEX idx_products_genre ON products (genre_id);
CREATE INDEX idx_products_arrived ON products (arrived_at);
CREATE INDEX idx_products_type ON products(product_type);
CREATE UNIQUE INDEX products_sku_unique ON products(sku);
ALTER TABLE supplier_receipt_items ADD COLUMN category_next TEXT NOT NULL DEFAULT 'game'
  CHECK (category_next IN ('game', 'console', 'controller', 'charger', 'ssd', 'accessory', 'psn', 'ps_plus'));
UPDATE supplier_receipt_items SET category_next = product_type;
ALTER TABLE supplier_receipt_items DROP COLUMN product_type;
ALTER TABLE supplier_receipt_items RENAME COLUMN category_next TO product_type;
