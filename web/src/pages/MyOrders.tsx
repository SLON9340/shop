import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Empty, ErrorBox, Loading } from '../components/States';
import { formatDate, formatRub } from '../format';
import { STATUS_HINT, STATUS_LABEL } from '../labels';
import { openPaymentChat } from '../payment';
import { useShop } from '../shop';
import { inTelegram } from '../telegram';
import type { PublicOrder } from '../types';

export function MyOrders() {
  const { config } = useShop();
  const [orders, setOrders] = useState<PublicOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api<{ orders: PublicOrder[] }>('/api/orders/my')
      .then((r) => setOrders(r.orders))
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    if (inTelegram) load();
  }, [load]);

  if (!inTelegram) {
    return (
      <Empty icon="📦" title="Мои заказы">
        <p className="muted">История заказов доступна, когда магазин открыт в Telegram.</p>
      </Empty>
    );
  }
  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!orders) return <Loading />;
  if (orders.length === 0) {
    return (
      <Empty icon="📦" title="Заказов пока нет">
        <Link to="/" className="btn btn-primary">
          В каталог
        </Link>
      </Empty>
    );
  }
  return (
    <div className="page">
      <h1 className="page-title">Мои заказы</h1>
      {orders.map((o) => (
        <div key={o.id} className="card order-card">
          <div className="order-head">
            <b>Заказ №{o.id}</b>
            <span className={`status status-${o.status}`}>{STATUS_LABEL[o.status]}</span>
          </div>
          <div className="muted small">
            {formatDate(o.createdAt)} · {STATUS_HINT[o.status]}
          </div>
          <ul className="summary">
            {o.items.map((i) => (
              <li key={i.productId}>
                <span>
                  {i.title} × {i.quantity}
                </span>
                <span>{formatRub(i.unitPriceKopecks * i.quantity)}</span>
              </li>
            ))}
          </ul>
          {o.discount && <p>{o.discount.title} · скидка {formatRub(o.discount.discount)} с {formatRub(o.discount.subtotal)}</p>}
          <div className="total-row">
            <span>Итого</span>
            <b>{formatRub(o.totalKopecks)}</b>
          </div>
          {config?.sellerUsername && o.status !== 'cancelled' && o.status !== 'completed' && (
            <button
              type="button"
              className="btn btn-secondary btn-block"
              onClick={() => openPaymentChat(config.sellerUsername, config.shopName, o.id, o.totalKopecks)}
            >
              💬 Оплата и вопросы · @{config.sellerUsername}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
