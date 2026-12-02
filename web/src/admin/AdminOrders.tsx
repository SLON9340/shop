import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { Empty, ErrorBox, Loading } from '../components/States';
import { formatDate, formatRub } from '../format';
import { STATUS_LABEL } from '../labels';
import type { AdminOrder, OrderStatus } from '../types';

const STATUSES = Object.keys(STATUS_LABEL) as OrderStatus[];
const PAGE = 30;

export function AdminOrders() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const [q, setQ] = useState(params.get('q') ?? '');
  const [orders, setOrders] = useState<AdminOrder[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const fetchPage = useCallback(
    (offset: number) => api<{ orders: AdminOrder[]; total: number }>('/api/admin/orders', { query: { status, q: q.trim(), limit: PAGE, offset } }),
    [status, q],
  );

  const load = useCallback(() => {
    setError(null);
    setOrders(null);
    fetchPage(0)
      .then((r) => {
        setOrders(r.orders);
        setTotal(r.total);
      })
      .catch((e: Error) => setError(e.message));
  }, [fetchPage]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const more = async () => {
    if (!orders) return;
    setLoadingMore(true);
    try {
      const r = await fetchPage(orders.length);
      setOrders([...orders, ...r.orders]);
      setTotal(r.total);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  };

  const setStatus = (s: string) =>
    setParams(
      (prev) => {
        const n = new URLSearchParams(prev);
        if (s) n.set('status', s);
        else n.delete('status');
        return n;
      },
      { replace: true },
    );

  return (
    <>
      <div className="toolbar">
        <input className="input" type="search" placeholder="№ заказа, имя, контакт" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск заказов" />
      </div>
      <div className="chips" role="group" aria-label="Статус">
        <button type="button" className={`chip ${!status ? 'chip-active' : ''}`} onClick={() => setStatus('')}>
          Все
        </button>
        {STATUSES.map((s) => (
          <button key={s} type="button" className={`chip ${status === s ? 'chip-active' : ''}`} onClick={() => setStatus(s)}>
            {STATUS_LABEL[s]}
          </button>
        ))}
      </div>

      {error ? (
        <ErrorBox message={error} onRetry={load} />
      ) : !orders ? (
        <Loading />
      ) : orders.length === 0 ? (
        <Empty icon="📭" title="Заказов нет" />
      ) : (
        <>
          <div className="muted small result-count">Найдено: {total}</div>
          <div className="card list">
            {orders.map((o) => (
              <Link key={o.id} to={`/admin/orders/${o.id}`} className="order-row">
                <div className="order-head">
                  <b>№{o.id}</b>
                  <span className={`status status-${o.status}`}>{STATUS_LABEL[o.status]}</span>
                </div>
                <div className="order-head">
                  <span>{o.customerName}</span>
                  <b>{formatRub(o.totalKopecks)}</b>
                </div>
                <div className="muted small">
                  {formatDate(o.createdAt)} · {o.deliveryMethod === 'pickup' ? 'самовывоз' : 'доставка'} · {o.items.reduce((s, i) => s + i.quantity, 0)} шт.
                </div>
              </Link>
            ))}
          </div>
          {orders.length < total && (
            <button type="button" className="btn btn-secondary btn-block" onClick={more} disabled={loadingMore}>
              {loadingMore ? 'Загрузка…' : 'Показать ещё'}
            </button>
          )}
        </>
      )}
    </>
  );
}
