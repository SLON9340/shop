ALTER TABLE products ADD COLUMN sku TEXT COLLATE NOCASE;
UPDATE products SET sku = 'OG-' || id;
CREATE UNIQUE INDEX products_sku_unique ON products(sku);
CREATE TRIGGER products_default_sku AFTER INSERT ON products WHEN NEW.sku IS NULL
BEGIN
  UPDATE products SET sku = 'OG-' || NEW.id WHERE id = NEW.id;
END;

ALTER TABLE supplier_receipt_items ADD COLUMN sku TEXT;
