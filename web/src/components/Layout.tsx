import { useEffect } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useCart } from '../cart';
import { useShop } from '../shop';
import { inTelegram, supports, tg } from '../telegram';

const ROOTS = new Set(['/', '/admin']);

/** BackButton Telegram: показывается везде, кроме корневых экранов. Вне Telegram — стрелка в шапке. */
function useBack() {
  const location = useLocation();
  const navigate = useNavigate();
  const isRoot = ROOTS.has(location.pathname);
  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate(location.pathname.startsWith('/admin') ? '/admin' : '/', { replace: true });
  };

  useEffect(() => {
    if (!supports('6.1') || !tg) return;
    const bb = tg.BackButton;
    if (isRoot) {
      bb.hide();
      return;
    }
    bb.show();
    bb.onClick(goBack);
    return () => {
      bb.offClick(goBack);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRoot, location.key]);

  return { isRoot, goBack };
}

export function Layout() {
  const { config } = useShop();
  const cart = useCart();
  const { isRoot, goBack } = useBack();
  const location = useLocation();
  const isAdmin = location.pathname.startsWith('/admin');

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  return (
    <div className="app">
      <header className={isAdmin ? "topbar" : "topbar brand-bar"}>
        {!inTelegram && !isRoot && (
          <button type="button" className="icon-btn" onClick={goBack} aria-label="Назад">
            ←
          </button>
        )}
        <Link to={isAdmin ? '/admin' : '/'} className="topbar-title">
          {isAdmin ? 'Управление магазином' : <img className="brand-logo" src="/opengamer-brand.png" alt={config?.shopName ?? 'OPENGAMER'} />}
        </Link>
        {!isAdmin && inTelegram && <Link className="cart-link" to="/favorites" aria-label="Избранное">♡</Link>}
        {!isAdmin && (
          <Link to="/cart" className="cart-link" aria-label={`Корзина, товаров: ${cart.count}`}>
            <svg aria-hidden="true" width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M2 3h3l3 13h11l3-10H6"/><circle cx="9" cy="20" r="1"/><circle cx="18" cy="20" r="1"/></svg>
            {cart.count > 0 && <span className="cart-count">{cart.count}</span>}
          </Link>
        )}
      </header>
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
