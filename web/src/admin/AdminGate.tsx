import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { adminSession, api, ApiError } from '../api';
import { ErrorBox, Loading } from '../components/States';
import { inTelegram } from '../telegram';

type State = { kind: 'loading' } | { kind: 'ok'; actor: string } | { kind: 'login' } | { kind: 'forbidden' } | { kind: 'error'; message: string };

/**
 * Вход в админку. Доступ определяет только сервер (GET /api/admin/session):
 * по проверенным initData + ADMIN_TELEGRAM_IDS или по паролю администратора.
 */
export function AdminGate() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  const check = useCallback(() => {
    setState({ kind: 'loading' });
    api<{ ok: true; actor: string }>('/api/admin/session')
      .then((r) => setState({ kind: 'ok', actor: r.actor }))
      .catch((e: Error) => {
        if (e instanceof ApiError && e.status === 401) {
          adminSession.clear();
          setState({ kind: 'login' });
        } else if (e instanceof ApiError && e.status === 403) setState({ kind: 'forbidden' });
        else setState({ kind: 'error', message: e.message });
      });
  }, []);
  useEffect(() => {
    check();
  }, [check]);

  if (state.kind === 'loading') return <Loading text="Проверяем доступ…" />;
  if (state.kind === 'error') return <ErrorBox message={state.message} onRetry={check} />;
  if (state.kind === 'forbidden') {
    return (
      <div className="state">
        <div className="state-icon">🔒</div>
        <h2 className="state-title">Нет доступа</h2>
        <p className="muted">Этот раздел доступен только владельцу магазина.</p>
        {!inTelegram && <LoginForm onDone={check} />}
      </div>
    );
  }
  if (state.kind === 'login') {
    return (
      <div className="page">
        <div className="card">
          <h1 className="page-title">Вход для владельца</h1>
          {inTelegram && <p className="muted">Ваш Telegram-аккаунт не указан в ADMIN_TELEGRAM_IDS.</p>}
          <LoginForm onDone={check} />
        </div>
      </div>
    );
  }

  return (
    <div className="page admin">
      <nav className="tabs" aria-label="Разделы админки">
        <NavLink to="/admin" end className={({ isActive }) => `tab ${isActive ? 'tab-active' : ''}`}>
          Товары
        </NavLink>
        <NavLink to="/admin/receipts" className={({ isActive }) => `tab ${isActive ? 'tab-active' : ''}`}>
          Поступления
        </NavLink>
        <NavLink to="/admin/orders" className={({ isActive }) => `tab ${isActive ? 'tab-active' : ''}`}>
          Заказы
        </NavLink>
        <NavLink to="/admin/promotions" className="tab">Акции</NavLink>
        <NavLink to="/admin/bundles" className="tab">Комплекты и спрос</NavLink>
        <NavLink to="/admin/activity" className="tab">Журнал</NavLink>
        <NavLink to="/" className="tab">
          Магазин
        </NavLink>
        {state.actor === 'admin:password' && (
          <button
            type="button"
            className="tab"
            onClick={() => {
              adminSession.clear();
              check();
            }}
          >
            Выйти
          </button>
        )}
      </nav>
      <Outlet />
    </div>
  );
}

function LoginForm({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string }>('/api/admin/login', { body: { password } });
      adminSession.set(r.token);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'PASSWORD_LOGIN_DISABLED' ? 'Вход по паролю отключён. Откройте админку из Telegram.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span className="label">Пароль администратора</span>
        <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {error && <div className="field-error">{error}</div>}
      <button type="submit" className="btn btn-primary btn-block" disabled={!password || busy}>
        {busy ? 'Вход…' : 'Войти'}
      </button>
    </form>
  );
}
