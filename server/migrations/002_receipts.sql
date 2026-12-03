-- Поступления от поставщиков (накладные) и закупочные цены.
-- Закупочная цена видна только администраторам: публичные API её не отдают.

ALTER TABLE products ADD COLUMN purchase_price_kopecks INTEGER
  CHECK (purchase_price_kopecks IS NULL OR purchase_price_kopecks >= 0);

CREATE TABLE supplier_receipts (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  status                  TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'applied')),
  source                  TEXT NOT NULL CHECK (source IN ('upload', 'telegram', 'manual')),
  supplier_name           TEXT NOT NULL DEFAULT '',
  document_number         TEXT NOT NULL DEFAULT '',
  document_date           TEXT NOT NULL DEFAULT '',
  document_total_kopecks  INTEGER,                      -- «Всего к оплате» из накладной, если найдено
  original_filename       TEXT,
  file_name               TEXT,                         -- имя сохранённого PDF (каталог не публичный)
  file_sha256             TEXT,                         -- защита от повторной загрузки той же накладной
  parse_warnings          TEXT NOT NULL DEFAULT '[]',   -- JSON-массив строк
  note                    TEXT NOT NULL DEFAULT '',
  created_by              TEXT NOT NULL,
  created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  applied_at              TEXT,
  applied_by              TEXT
);
CREATE INDEX idx_receipts_sha ON supplier_receipts (file_sha256);
CREATE INDEX idx_receipts_created ON supplier_receipts (created_at);

CREATE TABLE supplier_receipt_items (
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
  generation            TEXT CHECK (generation IN ('PS4', 'PS5')),
  condition             TEXT NOT NULL DEFAULT 'new' CHECK (condition IN ('new', 'used')),
  genre_name            TEXT,
  sale_price_kopecks    INTEGER CHECK (sale_price_kopecks IS NULL OR sale_price_kopecks >= 0),
  image_url             TEXT,
  publish               INTEGER NOT NULL DEFAULT 1 CHECK (publish IN (0, 1))
);
CREATE INDEX idx_receipt_items_receipt ON supplier_receipt_items (receipt_id, position);

-- Запомненные сопоставления «название у поставщика → товар магазина».
CREATE TABLE product_aliases (
  alias       TEXT PRIMARY KEY,
  product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
