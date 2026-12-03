-- Новые поступления, ключевые слова для поиска, уведомления покупателю о статусе заказа.

-- Когда товар последний раз поступил (создан или пополнен по накладной). Для бейджа «Новое поступление».
-- У уже существующих товаров остаётся пустым, чтобы после обновления весь каталог не стал «новинками».
ALTER TABLE products ADD COLUMN arrived_at TEXT;
-- Дополнительные слова для поиска (сленг, сокращения, русское название): «гта, колда, ведьмак».
ALTER TABLE products ADD COLUMN search_keywords TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_products_arrived ON products (arrived_at);

-- Покупатель согласился получать сообщения бота о статусе заказа.
ALTER TABLE orders ADD COLUMN notify_customer INTEGER NOT NULL DEFAULT 1 CHECK (notify_customer IN (0, 1));
