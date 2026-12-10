CREATE TABLE order_alerts (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  next_attempt INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX order_alerts_pending ON order_alerts(next_attempt) WHERE sent=0;
CREATE TRIGGER enqueue_order_alert AFTER INSERT ON orders BEGIN
  INSERT INTO order_alerts(order_id) VALUES(NEW.id);
END;
