ALTER TABLE products ADD COLUMN original_price_kopecks INTEGER
  CHECK (original_price_kopecks IS NULL OR original_price_kopecks > price_kopecks);
