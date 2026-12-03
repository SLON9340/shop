-- Telegram доставляет каждую страницу отдельно, в том числе после перезапуска приложения.
CREATE TABLE telegram_invoice_pages (
  chat_id INTEGER NOT NULL,
  admin_id INTEGER NOT NULL,
  album_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  file_id TEXT NOT NULL,
  filename TEXT,
  received_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (chat_id, admin_id, album_id, message_id)
);
CREATE INDEX idx_invoice_pages_expiry ON telegram_invoice_pages(received_at);
