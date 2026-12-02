import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useCart } from '../cart';
import { BottomAction } from '../components/BottomAction';
import { ProductCard } from '../components/ProductCard';
import { Empty, ErrorBox, Loading } from '../components/States';
import { formatRub, parseRubToKopecks, plural } from '../format';
import { useShop } from '../shop';
import { inTelegram, openSellerChat } from '../telegram';
import type { Product } from '../types';

const FILTER_KEYS = ['q', 'platform', 'generation', 'genreId', 'inStock', 'min', 'max'] as const;

export function Catalog() {
  const { config, me } = useShop();
  const cart = useCart();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [products, setProducts] = useState<Product[] | null>(null);
  const [genres, setGenres] = useState<{ id: number; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [search, setSearch] = useState(params.get('q') ?? '');

  const platform = params.get('platform') ?? '';
  const generation = params.get('generation') ?? '';
  const genreId = params.get('genreId') ?? '';
  const inStock = params.get('inStock') === '1';
  const min = params.get('min') ?? '';
  const max = params.get('max') ?? '';
  const q = params.get('q') ?? '';

  const setParam = useCallback(
    (key: string, value: string) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value) next.set(key, value);
          else next.delete(key);
          if (key === 'platform' && value !== 'playstation') next.delete('generation');
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  // Поиск с задержкой, чтобы не дёргать сервер на каждую букву.
  useEffect(() => {
    const t = setTimeout(() => {
      if (search.trim() !== q) setParam('q', search.trim());
    }, 300);
    return () => clearTimeout(t);
  }, [search, q, setParam]);

  const minK = min ? parseRubToKopecks(min) : null;
  const maxK = max ? parseRubToKopecks(max) : null;
  const priceError = (min && minK === null) || (max && maxK === null) ? 'Цена — число, например 1500' : null;

  const load = useCallback(() => {
    setError(null);
    setProducts(null);
    api<{ products: Product[] }>('/api/products', {
      query: {
        q,
        platform,
        generation: platform === 'playstation' ? generation : '',
        genreId,
        inStock: inStock ? 'true' : '',
        minPrice: minK ?? undefined,
        maxPrice: maxK ?? undefined,
      },
    })
      .then((r) => setProducts(r.products))
      .catch((e: Error) => setError(e.message));
  }, [q, platform, generation, genreId, inStock, minK, maxK]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    api<{ genres: { id: number; name: string }[] }>('/api/genres')
      .then((r) => setGenres(r.genres))
      .catch(() => setGenres([]));
  }, []);

  const activeFilters = useMemo(() => [genreId, inStock ? '1' : '', min, max].filter(Boolean).length, [genreId, inStock, min, max]);
  const hasDemo = products?.some((p) => p.isDemo);

  const resetAll = () => {
    setSearch('');
    setParams(new URLSearchParams(), { replace: true });
  };
  const anyFilter = FILTER_KEYS.some((k) => params.get(k));

  return (
    <div className="page">
      <section className="hero card">
        <h1>{config?.shopName ?? 'OPENGAMER'}</h1>
        <p className="muted">{config?.shopDescription}</p>
        <div className="hero-actions">
          {config?.sellerUsername && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => openSellerChat(config.sellerUsername)}>
              💬 Написать продавцу
            </button>
          )}
          {inTelegram && (
            <Link to="/orders" className="btn btn-secondary btn-sm">
              📦 Мои заказы
            </Link>
          )}
          {me?.isAdmin && (
            <Link to="/admin" className="btn btn-secondary btn-sm">
              ⚙️ Управление
            </Link>
          )}
        </div>
      </section>

      {hasDemo && (
        <div className="notice notice-warning" role="note">
          Сейчас в каталоге <b>тестовые товары</b>: названия, цены и остатки ненастоящие. Их нужно заменить реальными в панели
          администратора.
        </div>
      )}

      <div className="search">
        <input
          type="search"
          className="input"
          placeholder="Поиск по названию игры"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Поиск по названию игры"
          maxLength={100}
          enterKeyHint="search"
        />
      </div>

      <div className="chips" role="group" aria-label="Платформа">
        {[
          ['', 'Все'],
          ['playstation', 'PlayStation'],
          ['switch', 'Nintendo Switch'],
        ].map(([v, label]) => (
          <button key={v} type="button" className={`chip ${platform === v ? 'chip-active' : ''}`} aria-pressed={platform === v} onClick={() => setParam('platform', v!)}>
            {label}
          </button>
        ))}
        <button type="button" className={`chip ${showFilters || activeFilters ? 'chip-active' : ''}`} aria-expanded={showFilters} onClick={() => setShowFilters((s) => !s)}>
          Фильтры{activeFilters ? ` · ${activeFilters}` : ''}
        </button>
      </div>

      {platform === 'playstation' && (
        <div className="chips" role="group" aria-label="Поколение PlayStation">
          {[
            ['', 'PS4 и PS5'],
            ['PS4', 'PS4'],
            ['PS5', 'PS5'],
          ].map(([v, label]) => (
            <button key={v} type="button" className={`chip ${generation === v ? 'chip-active' : ''}`} aria-pressed={generation === v} onClick={() => setParam('generation', v!)}>
              {label}
            </button>
          ))}
        </div>
      )}

      {showFilters && (
        <div className="card filters">
          <label className="field">
            <span className="label">Жанр</span>
            <select className="input" value={genreId} onChange={(e) => setParam('genreId', e.target.value)}>
              <option value="">Все жанры</option>
              {genres.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={inStock} onChange={(e) => setParam('inStock', e.target.checked ? '1' : '')} />
            Только в наличии
          </label>
          <div className="row">
            <label className="field">
              <span className="label">Цена от, ₽</span>
              <input className="input" inputMode="decimal" value={min} onChange={(e) => setParam('min', e.target.value)} placeholder="0" />
            </label>
            <label className="field">
              <span className="label">до, ₽</span>
              <input className="input" inputMode="decimal" value={max} onChange={(e) => setParam('max', e.target.value)} placeholder="любая" />
            </label>
          </div>
          {priceError && <div className="field-error">{priceError}</div>}
        </div>
      )}

      {anyFilter && (
        <button type="button" className="link-btn" onClick={resetAll}>
          Сбросить поиск и фильтры
        </button>
      )}

      {error ? (
        <ErrorBox message={error} onRetry={load} />
      ) : !products ? (
        <Loading text="Загружаем каталог…" />
      ) : products.length === 0 ? (
        <Empty icon="🔍" title="Ничего не найдено">
          <p className="muted">Попробуйте изменить запрос или фильтры.</p>
        </Empty>
      ) : (
        <>
          <div className="muted small result-count">
            {products.length} {plural(products.length, 'игра', 'игры', 'игр')}
          </div>
          <div className="grid">
            {products.map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
          </div>
        </>
      )}

      {cart.count > 0 && (
        <BottomAction text={`Корзина · ${cart.count} шт. · ${formatRub(cart.totalKopecks)}`} onClick={() => navigate('/cart')} />
      )}
    </div>
  );
}
