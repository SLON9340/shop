import { useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { BottomAction } from '../components/BottomAction';
import { Empty } from '../components/States';
import { formatRub } from '../format';
import { STATUS_HINT, STATUS_LABEL } from '../labels';
import { openPaymentChat } from '../payment';
import { useShop } from '../shop';
import { inTelegram } from '../telegram';
import type { PublicOrder } from '../types';

const REDIRECTED_KEY = 'paymentRedirected';

export function OrderDone() {
  const location = useLocation();
  const navigate = useNavigate();
  const { config } = useShop();
  const order = (location.state as { order?: PublicOrder } | null)?.order;
  const seller = config?.sellerUsername;
  const shopName = config?.shopName ?? 'OPENGAMER';

  const goToPayment = () => {
    if (order && seller) openPaymentChat(seller, shopName, order.id, order.totalKopecks);
  };

  // В Telegram сразу перекидываем покупателя к администратору для оплаты (один раз на заказ).
  // В обычном браузере автоматическое открытие блокируется, поэтому там — только по кнопке.
  useEffect(() => {
    if (!inTelegram || !order || !seller) return;
    try {
      if (sessionStorage.getItem(REDIRECTED_KEY) === String(order.id)) return;
      sessionStorage.setItem(REDIRECTED_KEY, String(order.id));
    } catch {
      /* без sessionStorage просто открываем */
    }
    const t = setTimeout(goToPayment, 600); // даём увидеть номер заказа
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.id, seller]);

  if (!order) {
    return (
      <Empty icon="📦" title="Заказ не найден">
        <Link to="/" className="btn btn-primary">
          В каталог
        </Link>
      </Empty>
    );
  }

  return (
    <div className="page">
      <div className="card done">
        <div className="done-icon" aria-hidden>
          📨
        </div>
        <h1>Заказ №{order.id} отправлен продавцу</h1>
        <p>
          Статус: <span className={`status status-${order.status}`}>{STATUS_LABEL[order.status]}</span>
        </p>
        <p className="muted">{STATUS_HINT[order.status]}. Сохраните номер заказа.</p>
        <ul className="summary">
          {order.items.map((i) => (
            <li key={i.productId}>
              <span>
                {i.title} × {i.quantity}
              </span>
              <span>{formatRub(i.unitPriceKopecks * i.quantity)}</span>
            </li>
          ))}
        </ul>
        {order.discount && <p>{order.discount.title} · скидка {formatRub(order.discount.discount)} с {formatRub(order.discount.subtotal)}</p>}
        <div className="total-row">
          <span>Итого</span>
          <b>{formatRub(order.totalKopecks)}</b>
        </div>
      </div>

      {seller && (
        <div className="card payment">
          <h2 className="section-title">Оплата</h2>
          <p>
            Оплата проходит в личных сообщениях администратора магазина <b>@{seller}</b>. Нажмите кнопку — откроется чат с
            готовым сообщением о заказе №{order.id}, его нужно только отправить.
          </p>
          <p className="muted small">Не переводите деньги никому, кроме @{seller}. Заказ подтверждает продавец.</p>
          {inTelegram && (
            <button type="button" className="btn btn-secondary btn-block" onClick={() => navigate('/', { replace: true })}>
              Вернуться в каталог
            </button>
          )}
          {inTelegram && (
            <Link to="/orders" className="btn btn-secondary btn-block">
              📦 Мои заказы
            </Link>
          )}
        </div>
      )}

      {seller ? (
        <BottomAction text={`Перейти к оплате · @${seller}`} onClick={goToPayment} />
      ) : (
        <BottomAction text="Вернуться в каталог" onClick={() => navigate('/', { replace: true })} />
      )}
      {!inTelegram && seller && (
        <Link to="/" className="btn btn-secondary btn-block">
          Вернуться в каталог
        </Link>
      )}
    </div>
  );
}
