CREATE TABLE chat_checkouts (
  token TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL,
  expires INTEGER NOT NULL, owner INTEGER, order_id INTEGER REFERENCES orders(id)
);
CREATE INDEX chat_checkouts_expiry ON chat_checkouts(expires);
