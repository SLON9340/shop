import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../api';
import { ErrorBox, Loading } from '../components/States';
import { formatDate, formatRub } from '../format';
import { STATUS_LABEL } from '../labels';
import { confirmDialog, inTelegram, tg } from '../telegram';
import type { AdminOrder, OrderStatus } from '../types';

export function AdminOrderDetail() {
  const { id } = useParams();
  const [data, setData] = useState<{ order: AdminOrder; allowedTransitions: OrderStatus[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [alertStatus,setAlertStatus]=useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api<{ order: AdminOrder; allowedTransitions: OrderStatus[] }>(`/api/admin/orders/${encodeURIComponent(id ?? '')}`)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);

  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!data) return <Loading />;
  const { order, allowedTransitions } = data;

  async function change(to: OrderStatus) {
    if (to === 'cancelled' && !(await confirmDialog(`Отменить заказ №${order.id}? Товары вернутся на склад.`))) return;
    setBusy(true);
    setActionError(null);
    try {
      const r = await api<{ order: AdminOrder; allowedTransitions: OrderStatus[] }>(`/api/admin/orders/${order.id}/status`, {
        body: { status: to, note },
      });
      setData(r);
      setNote('');
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const openUser = () => {
    if (!order.telegram?.username) return;
    const url = `https://t.me/${order.telegram.username}`;
    if (inTelegram && tg) tg.openTelegramLink(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <>
      <div className="card">
        <div className="order-head">
          <h1 className="page-title">Заказ №{order.id}</h1>
          <span className={`status status-${order.status}`}>{STATUS_LABEL[order.status]}</span>
        </div>
        <div className="muted small">Создан {formatDate(order.createdAt)}</div>
        <button className="btn btn-secondary" disabled={busy} onClick={async()=>{
          setBusy(true);
          try {
            const result=await api<{sent:boolean}>('/api/admin/orders/'+order.id+'/group-alert',{method:'POST'});
            setAlertStatus(result.sent?'Telegram подтвердил отправку в группу':'Уведомление в очереди на отправку');
          } catch(e) {setAlertStatus((e as Error).message);}
          finally {setBusy(false);}
        }}>Отправить уведомление в группу</button>
        {alertStatus && <p role="status">{alertStatus}</p>}
        <dl className="specs">
          <dt>Имя</dt>
          <dd>{order.customerName}</dd>
          <dt>Контакт</dt>
          <dd>{order.contact}</dd>
          <dt>Telegram</dt>
          <dd>
            {order.telegram ? (
              order.telegram.username ? (
                <button type="button" className="link-btn" onClick={openUser}>
                  @{order.telegram.username}
                </button>
              ) : (
                `ID ${order.telegram.id}`
              )
            ) : (
              'заказ из браузера'
            )}
          </dd>
          <dt>Получение</dt>
          <dd>{order.deliveryMethod === 'pickup' ? 'Самовывоз' : 'Доставка'}</dd>
          {order.deliveryAddress && (
            <>
              <dt>Адрес</dt>
              <dd className="pre">{order.deliveryAddress}</dd>
            </>
          )}
          {order.comment && (
            <>
              <dt>Комментарий</dt>
              <dd className="pre">{order.comment}</dd>
            </>
          )}
        </dl>
      </div>

      <div className="card">
        <h2 className="section-title">Состав</h2>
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

      <div className="card form">
        <h2 className="section-title">Статус</h2>
        {allowedTransitions.length === 0 ? (
          <p className="muted">Заказ в финальном статусе, изменить его нельзя.</p>
        ) : (
          <>
            <label className="field">
              <span className="label">Комментарий к смене статуса (виден только в админке)</span>
              <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
            </label>
            <div className="status-actions">
              {allowedTransitions.map((s) => (
                <button key={s} type="button" disabled={busy} className={`btn ${s === 'cancelled' ? 'btn-danger' : 'btn-primary'}`} onClick={() => change(s)}>
                  {s === 'cancelled' ? 'Отменить заказ' : `→ ${STATUS_LABEL[s]}`}
                </button>
              ))}
            </div>
          </>
        )}
        {actionError && <div className="notice notice-error">{actionError}</div>}
      </div>

      {order.history && (
        <div className="card">
          <h2 className="section-title">История</h2>
          <ol className="history">
            {order.history.map((h, idx) => (
              <li key={idx}>
                <b>{STATUS_LABEL[h.toStatus]}</b> <span className="muted small">{formatDate(h.createdAt)} · {h.changedBy === 'customer' ? 'покупатель' : 'продавец'}</span>
                {h.note && <div className="small pre">{h.note}</div>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}
