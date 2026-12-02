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
      <header className="topbar">
        {!inTelegram && !isRoot && (
          <button type="button" className="icon-btn" onClick={goBack} aria-label="Назад">
            ←
          </button>
        )}
        <Link to={isAdmin ? '/admin' : '/'} className="topbar-title">
          {isAdmin ? 'Управление магазином' : (config?.shopName ?? 'OPENGAMER')}
        </Link>
        {!isAdmin && (
          <Link to="/cart" className="cart-link" aria-label={`Корзина, товаров: ${cart.count}`}>
            <span aria-hidden>🛒</span>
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
