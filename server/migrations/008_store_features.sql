CREATE TABLE watches (
  telegram_id INTEGER NOT NULL, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  favorite INTEGER NOT NULL DEFAULT 0, stock_alert INTEGER NOT NULL DEFAULT 0,
  price_alert INTEGER NOT NULL DEFAULT 0, last_price INTEGER NOT NULL, lease_until INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (telegram_id, product_id)
);
ALTER TABLE orders ADD COLUMN assignee TEXT;
CREATE TABLE bundle_parts (
  bundle_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  part_id INTEGER NOT NULL REFERENCES products(id), quantity INTEGER NOT NULL CHECK(quantity>0),
  PRIMARY KEY (bundle_id,part_id), CHECK(bundle_id<>part_id)
);
CREATE VIEW bundle_stock AS SELECT b.bundle_id, min(CASE WHEN p.is_active AND p.deleted_at IS NULL THEN p.stock/b.quantity ELSE 0 END) AS available
FROM bundle_parts b JOIN products p ON p.id=b.part_id GROUP BY b.bundle_id;
CREATE TRIGGER refresh_bundle_stock AFTER UPDATE OF stock,is_active,deleted_at ON products
BEGIN
 UPDATE products SET stock=(SELECT available FROM bundle_stock WHERE bundle_id=products.id)
 WHERE id IN (SELECT bundle_id FROM bundle_parts WHERE part_id=NEW.id OR bundle_id=NEW.id)
 AND stock<>(SELECT available FROM bundle_stock WHERE bundle_id=products.id);
END;
