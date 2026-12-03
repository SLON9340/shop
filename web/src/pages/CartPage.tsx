import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useCart } from '../cart';
import { BottomAction } from '../components/BottomAction';
import { Cover } from '../components/Cover';
import { Stepper } from '../components/Stepper';
import { Empty, ErrorBox } from '../components/States';
import { formatRub } from '../format';
import { platformLabel } from '../labels';
import type { CartCheck } from '../types';

/** Проверяем корзину на сервере при каждом изменении: актуальные цены и остатки. */
export function useCartCheck(promoCode = '') {
  const cart = useCart();
  const [check, setCheck] = useState<CartCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const key = useMemo(() => cart.items.map((i) => `${i.productId}:${i.quantity}`).join(','), [cart.items]);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (cart.items.length === 0) {
      setCheck(null);
      return;
    }
    let cancelled = false;
    setCheck(null);
    setLoading(true);
    setError(null);
    const t = setTimeout(() => {
      api<CartCheck>('/api/cart/check', { body: { promoCode, items: cart.items.map((i) => ({ productId: i.productId, quantity: i.quantity })) } })
        .then((r) => {
          if (cancelled) return;
          setCheck(r);
          for (const l of r.lines) cart.syncStock(l.productId, l.available, l.unitPriceKopecks || undefined);
        })
        .catch((e: Error) => !cancelled && setError(e.message))
        .finally(() => !cancelled && setLoading(false));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick, promoCode]);

  return { check, error, loading, retry: () => setTick((t) => t + 1) };
}

export function CartPage() {
  const cart = useCart();
  const navigate = useNavigate();
  const { check, error, loading, retry } = useCartCheck();

  if (cart.items.length === 0) {
    return (
      <Empty icon="🛒" title="Корзина пуста">
        <p className="muted">Добавьте товары из каталога.</p>
        <Link to="/" className="btn btn-primary">
          Перейти в каталог
        </Link>
      </Empty>
    );
  }

  const lineOf = (id: number) => check?.lines.find((l) => l.productId === id);
  const hasProblems = check ? !check.ok : false;

  return (
    <div className="page">
      <h1 className="page-title">Корзина</h1>
      <div className="card list">
        {cart.items.map((item) => {
          const line = lineOf(item.productId);
          const available = line ? line.available : item.stock;
          const price = line && line.unitPriceKopecks ? line.unitPriceKopecks : item.priceKopecks;
          return (
            <div key={item.productId} className="cart-row">
              <Link to={`/product/${item.productId}`}>
                <Cover product={item} size="thumb" />
              </Link>
              <div className="cart-row-main">
                <Link to={`/product/${item.productId}`} className="cart-row-title">
                  {item.title}
                </Link>
                <div className="muted small">{platformLabel(item)}</div>
                <div className="price">{formatRub(price * item.quantity)}</div>
                {item.quantity > 1 && <div className="muted small">{formatRub(price)} за шт.</div>}
                {line?.problem === 'NOT_AVAILABLE' && (
                  <div className="field-error">
                    Товара больше нет в наличии.{' '}
                    <button type="button" className="link-btn" onClick={() => cart.remove(item.productId)}>
                      Убрать
                    </button>
                  </div>
                )}
                {line?.problem === 'INSUFFICIENT_STOCK' && (
                  <div className="field-error">
                    Доступно только {line.available} шт.{' '}
                    <button type="button" className="link-btn" onClick={() => cart.setQuantity(item.productId, line.available)}>
                      Исправить
                    </button>
                  </div>
                )}
                <div className="cart-row-actions">
                  <Stepper value={item.quantity} max={Math.max(available, 1)} onChange={(v) => cart.setQuantity(item.productId, v)} />
                  <button type="button" className="link-btn danger" onClick={() => cart.remove(item.productId)}>
                    Удалить
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {error && <ErrorBox message={error} onRetry={retry} />}

      {check && check.promotion.discount>0 && <p>{check.promotion.title} · скидка {formatRub(check.promotion.discount)}</p>}
      <div className="card total-row">
        <span>Итого</span>
        <b>{check ? formatRub(check.totalKopecks) : loading ? '…' : formatRub(cart.totalKopecks)}</b>
      </div>
      {hasProblems && <div className="notice notice-error">Исправьте количество товаров, чтобы оформить заказ.</div>}
      <p className="muted small">Онлайн-оплаты в приложении нет: после оформления вы перейдёте в Telegram к администратору магазина для оплаты. Заказ становится подтверждённым только после ответа продавца.</p>

      <BottomAction text="Оформить заказ" disabled={!check || hasProblems || Boolean(error)} loading={loading && !check} onClick={() => navigate('/checkout')} />
    </div>
  );
}
