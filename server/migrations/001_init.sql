-- Начальная схема базы данных магазина.
-- Все цены хранятся в копейках (INTEGER), чтобы избежать ошибок округления.

CREATE TABLE genres (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE products (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  title          TEXT    NOT NULL,
  title_search   TEXT    NOT NULL,              -- нормализованное название для поиска (нижний регистр, ё→е)
  platform       TEXT    NOT NULL CHECK (platform IN ('playstation', 'switch')),
  generation     TEXT    CHECK (generation IN ('PS4', 'PS5')),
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
  -- у PlayStation обязательно поколение, у Switch его нет
  CHECK ((platform = 'playstation' AND generation IS NOT NULL) OR (platform = 'switch' AND generation IS NULL))
);
CREATE INDEX idx_products_catalog ON products (deleted_at, is_active, platform, generation);
CREATE INDEX idx_products_genre ON products (genre_id);

-- Только то, что нужно для связи заказа с пользователем Telegram.
CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id   INTEGER NOT NULL UNIQUE,
  username      TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE orders (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,  -- номер заказа для покупателя
  user_id            INTEGER REFERENCES users(id) ON DELETE SET NULL,
  client_request_id  TEXT    NOT NULL UNIQUE,             -- ключ идемпотентности (защита от двойной отправки)
  status             TEXT    NOT NULL DEFAULT 'new'
                     CHECK (status IN ('new', 'confirmed', 'ready', 'shipped', 'completed', 'cancelled')),
  customer_name      TEXT    NOT NULL,
  contact            TEXT    NOT NULL,
  delivery_method    TEXT    NOT NULL CHECK (delivery_method IN ('pickup', 'delivery')),
  delivery_address   TEXT,
  comment            TEXT    NOT NULL DEFAULT '',
  total_kopecks      INTEGER NOT NULL CHECK (total_kopecks >= 0),
  stock_returned     INTEGER NOT NULL DEFAULT 0 CHECK (stock_returned IN (0, 1)),
  created_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_orders_status ON orders (status, created_at);
CREATE INDEX idx_orders_user ON orders (user_id, created_at);

CREATE TABLE order_items (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id            INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id          INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  title_snapshot      TEXT    NOT NULL,   -- название и цена на момент заказа
  unit_price_kopecks  INTEGER NOT NULL CHECK (unit_price_kopecks >= 0),
  quantity            INTEGER NOT NULL CHECK (quantity > 0),
  UNIQUE (order_id, product_id)
);
CREATE INDEX idx_order_items_product ON order_items (product_id);

CREATE TABLE order_status_history (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id     INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status  TEXT,
  to_status    TEXT NOT NULL,
  changed_by   TEXT NOT NULL,   -- 'customer', 'admin:tg:<id>', 'admin:password'
  note         TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_status_history_order ON order_status_history (order_id, id);
