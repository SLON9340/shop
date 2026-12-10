import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Cover } from '../components/Cover';
import { Empty, ErrorBox, Loading } from '../components/States';
import { formatRub, kopecksToInput, markupLabel, parseRubToKopecks } from '../format';
import { platformLabel } from '../labels';
import type { AdminProduct } from '../types';

import { ProductTypeSelect } from '../components/ProductTypeSelect';

interface Summary {
  lowStock: AdminProduct[];
  orderCounts: Record<string, number>;
  notificationsEnabled: boolean;
}

export function AdminProducts() {
  const [data, setData] = useState<{ products: AdminProduct[]; lowStockThreshold: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [productType, setProductType] = useState('');
  const [system, setSystem] = useState('');
  const [clearance, setClearance] = useState(false);
  const [lowOnly, setLowOnly] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const latest = useRef(0);

  const load = useCallback(() => {
    const request = ++latest.current;
    setError(null);
    const query = {
      q, productType, clearance: clearance ? 'true' : '', lowStock: lowOnly ? 'true' : '',
      platform: system.startsWith('PS') ? 'playstation' : system,
      generation: system.startsWith('PS') ? system : '',
    };
    api<{ products: AdminProduct[]; lowStockThreshold: number }>('/api/admin/products', { query })
      .then(result => { if (request === latest.current) setData(result); })
      .catch((e: Error) => { if (request === latest.current) setError(e.message); });
  }, [q, clearance, lowOnly, productType, system]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => { clearTimeout(t); latest.current++; };
  }, [load]);

  const loadSummary = useCallback(() => {
    api<Summary>('/api/admin/summary').then(setSummary).catch(() => undefined);
  }, []);
  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  const onSaved = (p: AdminProduct) => {
    setData((d) => (d ? { ...d, products: d.products.map((x) => (x.id === p.id ? p : x)) } : d));
    loadSummary();
  };

  return (
    <>
      {summary && (summary.orderCounts.new ?? 0) > 0 && (
        <Link to="/admin/orders?status=new" className="notice notice-info">
          Новых заказов: <b>{summary.orderCounts.new}</b> — ожидают подтверждения
        </Link>
      )}
      {summary && !summary.notificationsEnabled && (
        <div className="notice notice-warning">Уведомления в Telegram отключены: задайте TELEGRAM_BOT_TOKEN и OWNER_CHAT_ID.</div>
      )}
      {summary && summary.lowStock.length > 0 && (
        <div className="notice notice-warning">
          ⚠️ Низкий остаток у {summary.lowStock.length} товар(ов):{' '}
          {summary.lowStock
            .slice(0, 5)
            .map((p) => `${p.title} (${p.stock})`)
            .join(', ')}
          {summary.lowStock.length > 5 ? '…' : ''}
        </div>
      )}

      <div className="toolbar">
        <input className="input" type="search" placeholder="Поиск товара" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск товара" />
        <Link to="/admin/products/new" className="btn btn-primary">
          + Товар
        </Link>
      </div>
      <p className="muted small">Закупочные цены видят только администраторы — покупателям они не показываются.</p>
      <div className="row">
        <label className="field"><span className="label">Платформа</span>
          <select className="input" value={system} onChange={e => setSystem(e.target.value)}>
            <option value="">Все платформы</option><option value="playstation">PlayStation</option>
            {['PS3', 'PS4', 'PS5'].map(g => <option key={g}>{g}</option>)}
            <option value="switch">Nintendo Switch 2</option>
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={clearance} onChange={e => setClearance(e.target.checked)} />Только уценка</label>
        <ProductTypeSelect value={productType} onChange={setProductType} all />
      </div>
      <label className="check">
        <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} />
        Только с низким остатком
      </label>

      {error ? (
        <ErrorBox message={error} onRetry={load} />
      ) : !data ? (
        <Loading />
      ) : data.products.length === 0 ? (
        <Empty icon="📀" title="Товаров нет">
          <Link to="/admin/products/new" className="btn btn-primary">
            Добавить товар
          </Link>
        </Empty>
      ) : (
        <div className="card list">
          {data.products.map((p) => (
            <AdminProductRow key={p.id} product={p} threshold={data.lowStockThreshold} onSaved={onSaved} />
          ))}
        </div>
      )}
    </>
  );
}

function AdminProductRow({ product, threshold, onSaved }: { product: AdminProduct; threshold: number; onSaved: (p: AdminProduct) => void }) {
  const [price, setPrice] = useState(kopecksToInput(product.priceKopecks));
  const [cost, setCost] = useState(product.purchasePriceKopecks === null ? '' : kopecksToInput(product.purchasePriceKopecks));
  const [stock, setStock] = useState(String(product.stock));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPrice(kopecksToInput(product.priceKopecks));
    setCost(product.purchasePriceKopecks === null ? '' : kopecksToInput(product.purchasePriceKopecks));
    setStock(String(product.stock));
  }, [product.priceKopecks, product.purchasePriceKopecks, product.stock]);

  const priceK = parseRubToKopecks(price);
  const costK = cost.trim() === '' ? null : parseRubToKopecks(cost);
  const costValid = cost.trim() === '' || costK !== null;
  const stockN = /^\d{1,6}$/.test(stock) ? Number(stock) : null;
  const dirty = priceK !== product.priceKopecks || stockN !== product.stock || costK !== product.purchasePriceKopecks;
  const markup = markupLabel(product.priceKopecks, product.purchasePriceKopecks);

  async function save() {
    if (priceK === null || stockN === null || !costValid) {
      setError('Проверьте цены и количество');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ product: AdminProduct }>(`/api/admin/products/${product.id}`, {
        method: 'PATCH',
        body: { priceKopecks: priceK, stock: stockN, purchasePriceKopecks: costK },
      });
      onSaved(r.product);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-row">
      <Cover product={product} size="thumb" />
      <div className="admin-row-main">
        <Link to={`/admin/products/${product.id}`} className="cart-row-title">
          {product.title} {product.originalPriceKopecks != null && <span className="badge clearance-badge">Уценка</span>}
        </Link>
        <div className="muted small">Артикул {product.sku}</div>
        <div className="badges">
          <span className="badge">{platformLabel(product)}</span>
          {!product.isActive && <span className="badge badge-muted">Скрыт</span>}
          {product.isDemo && <span className="badge badge-demo">Тест</span>}
          {product.stock <= threshold && <span className={`badge ${product.stock === 0 ? 'badge-danger' : 'badge-warning'}`}>{product.stock === 0 ? 'Закончился' : 'Мало'}</span>}
        </div>
        <div className="inline-edit">
          <label>
            <span className="muted small">Закупка, ₽</span>
            <input className="input input-sm" inputMode="decimal" value={cost} placeholder="—" onChange={(e) => setCost(e.target.value)} aria-invalid={!costValid} />
          </label>
          <label>
            <span className="muted small">Продажа, ₽</span>
            <input className="input input-sm" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} aria-invalid={priceK === null} />
          </label>
          <label>
            <span className="muted small">Остаток</span>
            <input className="input input-sm" inputMode="numeric" value={stock} onChange={(e) => setStock(e.target.value)} aria-invalid={stockN === null} />
          </label>
          <button type="button" className="btn btn-primary btn-sm" disabled={!dirty || busy} onClick={save}>
            {busy ? '…' : 'Сохранить'}
          </button>
        </div>
        {!dirty && (
          <div className="muted small">
            Продажа {formatRub(product.priceKopecks)}
            {product.purchasePriceKopecks !== null && (
              <>
                {' · '}закупка {formatRub(product.purchasePriceKopecks)}
                {markup && <span className={product.priceKopecks < product.purchasePriceKopecks ? 'text-danger' : 'text-success'}> · {markup}</span>}
              </>
            )}
          </div>
        )}
        {error && <div className="field-error">{error}</div>}
      </div>
    </div>
  );
}
