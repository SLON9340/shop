ALTER TABLE products ADD COLUMN console_details TEXT NOT NULL DEFAULT '{}';
CREATE TABLE promotions (
 id INTEGER PRIMARY KEY, title TEXT NOT NULL, code TEXT COLLATE NOCASE UNIQUE,
 kind TEXT NOT NULL CHECK(kind IN ('percent','fixed')), amount INTEGER NOT NULL CHECK(amount>0),
 expires TEXT NOT NULL, minimum INTEGER NOT NULL DEFAULT 0, max_uses INTEGER, per_user INTEGER,
 product_id INTEGER REFERENCES products(id) ON DELETE RESTRICT, category TEXT, system TEXT,
 enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE order_discounts (
 order_id INTEGER PRIMARY KEY REFERENCES orders(id), promotion_id INTEGER NOT NULL REFERENCES promotions(id),
 subtotal INTEGER NOT NULL, discount INTEGER NOT NULL, title TEXT NOT NULL
);
CREATE INDEX idx_discount_promotion ON order_discounts(promotion_id);
CREATE TABLE admin_activity (
 id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL
);
INSERT INTO admin_activity(at,actor,action,detail) SELECT created_at,created_by,'Создано поступление','#'||id FROM supplier_receipts;
CREATE TRIGGER log_receipt_created AFTER INSERT ON supplier_receipts BEGIN
 INSERT INTO admin_activity(actor,action,detail) VALUES(NEW.created_by,'Создано поступление','#'||NEW.id);
END;
