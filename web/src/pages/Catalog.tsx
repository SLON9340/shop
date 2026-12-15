import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ProductTypeSelect } from '../components/ProductTypeSelect';
import { productLabels, type ProductType } from '../productTypes';
import { useCatalogRefresh } from '../useCatalogRefresh';
import { api } from '../api';
import { useCart } from '../cart';
import { BottomAction } from '../components/BottomAction';
import { ProductCard } from '../components/ProductCard';
import { Empty, ErrorBox, Loading } from '../components/States';
import { formatRub, parseRubToKopecks, plural } from '../format';
import { useShop } from '../shop';
import { inTelegram, openSellerChat } from '../telegram';
import type { Product, ProductSort } from '../types';

const FILTER_KEYS = ['q', 'platform', 'generation', 'genreId', 'productType', 'inStock', 'min', 'max', 'newOnly'] as const;

const SORT_LABEL: Record<ProductSort, string> = {
  default: 'По названию',
  price_asc: 'Сначала дешевле',
  price_desc: 'Сначала дороже',
  new: 'Сначала новые поступления',
};

export function Catalog({ clearance = false }: { clearance?: boolean }) {
  const { config, me } = useShop();
  const cart = useCart();
  type Offer = {title:string;kind:string;amount:number;expires:string;minimum:number;category:ProductType|null;system:string|null;product:string|null;per_user:number|null};
  const [offers,setOffers]=useState<Offer[]>([]);
  useEffect(()=>{
    let active=true;
    const refresh=()=>api<{offers:Offer[]}>('/api/promotions').then(r=>{if(active)setOffers(r.offers);}).catch(()=>{if(active)setOffers([]);});
    void refresh();
    const timer=setInterval(refresh,30000);
    return ()=>{active=false;clearInterval(timer);};
  },[]);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [products, setProducts] = useState<Product[] | null>(null);
  const [genres, setGenres] = useState<{ id: number; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(() => params.has('productType'));
  const latest = useRef(0);
  const [search, setSearch] = useState(params.get('q') ?? '');

  const platform = params.get('platform') ?? '';
  const generation = params.get('generation') ?? '';
  const productType = params.get('productType') ?? '';
  const genreId = params.get('genreId') ?? '';
  const inStock = params.get('inStock') === '1';
  const min = params.get('min') ?? '';
  const max = params.get('max') ?? '';
  const q = params.get('q') ?? '';
  const newOnly = params.get('newOnly') === '1';
  const sortParam = params.get('sort') ?? '';
  const sort: ProductSort = sortParam in SORT_LABEL ? (sortParam as ProductSort) : 'default';
  const [arrivals, setArrivals] = useState<Product[]>([]);

  const setParam = useCallback(
    (key: string, value: string) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value) next.set(key, value);
          else next.delete(key);
          if (key === 'platform') next.delete('generation');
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

  const load = useCallback((background = false) => {
    const request = ++latest.current;
    if (!background) { setError(null); setProducts(null); }
    api<{ products: Product[] }>('/api/products', {
      query: {
        q,
        platform,
        generation: platform === 'playstation' ? generation : '',
        clearance: clearance ? 'true' : '',
        productType, genreId,
        inStock: inStock ? 'true' : '',
        minPrice: minK ?? undefined,
        maxPrice: maxK ?? undefined,
        newOnly: newOnly ? 'true' : '',
        sort: sort === 'default' ? '' : sort,
      },
    })
      .then((r) => { if (request === latest.current) { setProducts(r.products); setError(null); } })
      .catch((e: Error) => { if (!background && request === latest.current) setError(e.message); });
  }, [clearance, q, platform, generation, productType, genreId, inStock, minK, maxK, newOnly, sort]);

  useEffect(() => {
    load();
    return () => { latest.current++; };
  }, [load]);
  useCatalogRefresh(useCallback(() => load(true), [load]));
  // Лента «Новые поступления» на главной.
  const arrivalsRequest = useRef(0);
  const loadArrivals = useCallback(() => {
    if (clearance) return;
    const request = ++arrivalsRequest.current;
    api<{ products: Product[] }>('/api/products', { query: { newOnly: 'true', inStock: 'true', sort: 'new' } })
      .then(r => { if (request === arrivalsRequest.current) setArrivals(r.products.slice(0, 12)); })
      .catch(() => { /* Лента поступлений необязательна для просмотра каталога. */ });
  }, [clearance]);
  useEffect(() => {
    loadArrivals();
    return () => { arrivalsRequest.current++; };
  }, [loadArrivals]);
  useCatalogRefresh(loadArrivals);
  useEffect(() => {
    api<{ genres: { id: number; name: string }[] }>('/api/genres')
      .then((r) => setGenres(r.genres))
      .catch(() => setGenres([]));
  }, []);

  const activeFilters = useMemo(() => [productType, genreId, inStock ? '1' : '', min, max].filter(Boolean).length, [productType, genreId, inStock, min, max]);

  const resetAll = () => {
    setSearch('');
    setParams(new URLSearchParams(), { replace: true });
  };
  const anyFilter = FILTER_KEYS.some((k) => params.get(k));

  return (
    <div className="page">
      {clearance ? <section className="card"><Link to="/">← Каталог</Link><h1>Уценка</h1><p>Товары со скидкой из-за состояния упаковки или самого товара. Подробности и фотографии — в карточке.</p></section> : <>
      <section className="hero card winter-hero">
        <div className="winter-banner"><h1>С Новым<br />годом!</h1></div>
        <p className="muted">{config?.shopDescription}</p>
        <div className="hero-actions">
          <Link className="btn btn-secondary btn-sm" to="/?productType=ssd">SSD-накопители</Link>
          <Link className="btn btn-secondary btn-sm" to="/clearance">Уценка</Link>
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

      <details className="card winter-about"><summary>О магазине и наши ссылки</summary><div className="stack">
        <a href="https://www.avito.ru/user/d739b5689700ac146eb10ba82fe469eb/profile?src=sharing" target="_blank" rel="noopener noreferrer">🛍️ Магазин на Авито</a>
        <a href="https://t.me/OPENGAMER5" target="_blank" rel="noopener noreferrer" onClick={e => {
          if (inTelegram) { e.preventDefault(); openSellerChat('OPENGAMER5'); }
        }}>📰 Новостная группа</a>
        <div>📦 Тысячи доставок, 10 лет опыта и безупречная история сделок.</div>
      </div></details>

      {offers.filter(o=>Date.parse(o.expires)>Date.now()).map((o,i)=><article className="card" key={i}>
        <strong>{o.title} · скидка {o.kind==='percent'?o.amount+'%':formatRub(o.amount)}</strong>
        <p>{[o.product,o.category && productLabels[o.category],o.system==='switch'?'Nintendo Switch 2':o.system,
          o.minimum>0 && 'заказ от '+formatRub(o.minimum),o.per_user && 'на покупателя: '+o.per_user].filter(Boolean).join(' · ') || 'На весь каталог'}</p>
        <small>До {new Date(o.expires).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})} МСК</small>
      </article>)}
      </>}
      <div className="search">
        <input
          type="search"
          className="input"
          placeholder="Поиск: название, «гта», «фифа»…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Поиск по названию товара"
          maxLength={100}
          enterKeyHint="search"
        />
      </div>

      <div className="console-filters" role="group" aria-label="Консоли">
        {['PS3', 'PS4', 'PS5', 'Switch 2'].map(label => {
          const isSwitch = label === 'Switch 2';
          const selected = isSwitch ? platform === 'switch' : platform === 'playstation' && generation === label;
          return <button type="button" key={label} aria-pressed={selected}
            className={`chip console-chip ${selected ? 'chip-active' : ''}`}
            onClick={() => setParams(prev => {
              const next = new URLSearchParams(prev);
              next.set('platform', isSwitch ? 'switch' : 'playstation');
              if (isSwitch) next.delete('generation');
              else next.set('generation', label);
              return next;
            }, { replace: true })}>
            <span aria-hidden="true" className={'console-icon ' + (isSwitch ? 'switch-icon' : 'ps-icon')} />
            {label}
          </button>;
        })}
      </div>
      <div className="chips" role="group" aria-label="Платформа">
        {[['', 'Все'], ['playstation', 'Все PlayStation']].map(([value,label]) =>
          <button type="button" key={value} className={`chip ${platform === value && !generation ? 'chip-active' : ''}`}
            aria-pressed={platform === value && !generation} onClick={() => setParam('platform', value!)}>{label}</button>
        )}
        <button
          type="button"
          className={`chip ${newOnly ? 'chip-active' : ''}`}
          aria-pressed={newOnly}
          onClick={() => setParam('newOnly', newOnly ? '' : '1')}
        >
          ✨ Новинки
        </button>
        <button type="button" className={`chip ${showFilters || activeFilters ? 'chip-active' : ''}`} aria-expanded={showFilters} onClick={() => setShowFilters((s) => !s)}>
          Фильтры{activeFilters ? ` · ${activeFilters}` : ''}
        </button>
      </div>

      {showFilters && (
        <div className="card filters">
          <ProductTypeSelect value={productType} onChange={v => setParam('productType', v)} all />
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

      {!anyFilter && arrivals.length > 0 && (
        <section className="arrivals" aria-label="Новые поступления">
          <div className="arrivals-head">
            <h2 className="section-title">✨ Новые поступления</h2>
            <button
              type="button"
              className="link-btn"
              onClick={() =>
                setParams(
                  (prev) => {
                    const next = new URLSearchParams(prev);
                    next.set('newOnly', '1');
                    next.set('sort', 'new');
                    return next;
                  },
                  { replace: true },
                )
              }
            >
              Все →
            </button>
          </div>
          <div className="strip">
            {arrivals.map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
          </div>
        </section>
      )}

      {error ? (
        <ErrorBox message={error} onRetry={() => load()} />
      ) : !products ? (
        <Loading text="Загружаем каталог…" />
      ) : products.length === 0 ? (
        <Empty icon="🔍" title={clearance && !anyFilter ? 'Пока нет товаров с уценкой' : 'Ничего не найдено'}>
          {clearance && !anyFilter ? <Link to="/">Перейти в каталог</Link> : <p className="muted">Попробуйте изменить запрос или фильтры.</p>}
        </Empty>
      ) : (
        <>
          <div className="result-bar">
            <span className="muted small">
              {products.length} {plural(products.length, 'товар', 'товара', 'товаров')}
              {q && sort === 'default' ? ' · по совпадению' : ''}
            </span>
            <select className="sort-select" value={sort} onChange={(e) => setParam('sort', e.target.value === 'default' ? '' : e.target.value)} aria-label="Сортировка">
              {(Object.keys(SORT_LABEL) as ProductSort[]).map((k) => (
                <option key={k} value={k}>
                  {k === 'default' && q ? 'По совпадению' : SORT_LABEL[k]}
                </option>
              ))}
            </select>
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
