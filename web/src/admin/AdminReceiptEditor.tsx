import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, adminSession } from '../api';
import { BottomAction } from '../components/BottomAction';
import { Cover } from '../components/Cover';
import { ErrorBox, Loading } from '../components/States';
import { formatDate, formatRub, kopecksToInput, markupLabel, parseRubToKopecks, plural, priceWithMarkup, type PriceRounding } from '../format';
import { CONDITION_LABEL, platformLabel } from '../labels';
import { confirmDialog, getInitData, haptic } from '../telegram';
import type { AdminProduct, Condition, MatchKind, Receipt, ReceiptAction, ReceiptItem, ReceiptProductBrief } from '../types';
import { uploadImage } from './upload';

import { ProductTypeSelect } from '../components/ProductTypeSelect';
import { isPlayStationService, type ProductType } from '../productTypes';

type PlatformKey = '' | 'playstation' | 'PS3' | 'PS5' | 'PS4' | 'switch';

interface Draft {
  key: string;
  sku: string;
  title: string;
  sourceTitle: string;
  rawText: string;
  qty: string;
  cost: string;
  action: ReceiptAction;
  product: ReceiptProductBrief | null;
  suggested: ReceiptProductBrief | null;
  matchKind: MatchKind;
  platform: PlatformKey;
  productType: ProductType;
  condition: Condition;
  genreName: string;
  sale: string;
  imageUrl: string;
  publish: boolean;
}

let keySeq = 0;
const nextKey = () => `k${++keySeq}`;

function toPlatformKey(i: { platform: string | null; generation: string | null }): PlatformKey {
  if (i.platform === 'switch') return 'switch';
  if (i.platform === 'playstation') return i.generation === 'PS3' || i.generation === 'PS4' || i.generation === 'PS5' ? i.generation : 'playstation';
  return '';
}

function toDraft(i: ReceiptItem, discPhoto?: boolean): Draft {
  return {
    key: nextKey(),
    sku: i.sku ?? '',
    title: i.title,
    sourceTitle: i.sourceTitle,
    rawText: i.rawText,
    qty: String(i.quantity),
    cost: discPhoto && !i.unitCostKopecks ? '' : kopecksToInput(i.unitCostKopecks),
    action: i.action,
    product: i.product,
    suggested: i.suggestedProduct,
    matchKind: i.matchKind,
    platform: toPlatformKey(i),
    productType: i.productType,
    condition: i.condition,
    genreName: i.genreName ?? '',
    sale: i.salePriceKopecks === null ? '' : kopecksToInput(i.salePriceKopecks),
    imageUrl: i.imageUrl ?? '',
    publish: i.publish,
  };
}

function emptyDraft(): Draft {
  return {
    key: nextKey(),
    sku: '',
    title: '',
    sourceTitle: '',
    rawText: '',
    qty: '1',
    cost: '',
    action: 'create',
    product: null,
    suggested: null,
    matchKind: 'manual',
    platform: '',
    productType: 'game',
    condition: 'new',
    genreName: '',
    sale: '',
    imageUrl: '',
    publish: true,
  };
}

const qtyOf = (d: Draft) => (/^\d{1,6}$/.test(d.qty.trim()) ? Number(d.qty.trim()) : null);
const costOf = (d: Draft) => parseRubToKopecks(d.cost);
const saleOf = (d: Draft) => (d.sale.trim() ? parseRubToKopecks(d.sale) : null);

/** Проверка на клиенте — только подсказка; окончательно всё проверяет сервер. */
function draftProblems(d: Draft): string[] {
  if (d.action === 'skip') return [];
  const p: string[] = [];
  if (!d.title.trim()) p.push('название');
  if (!qtyOf(d)) p.push('количество');
  if (costOf(d) === null) p.push('закупочная цена');
  if (d.action === 'add_stock' && !d.product) p.push('товар для пополнения');
  if (d.action === 'create') {
    if (!d.platform || (d.platform === 'playstation' && ['game', 'console'].includes(d.productType))) p.push('платформа');
    if (!saleOf(d)) p.push('цена продажи');
  }
  if (d.sale.trim() && saleOf(d) === null) p.push('цена продажи в рублях');
  return p;
}

function toPayload(d: Draft) {
  const platform = d.platform === 'switch' ? 'switch' : d.platform ? 'playstation' : null;
  return {
    sku: d.sku.trim(),
    title: d.title.trim() || d.sourceTitle || 'Без названия',
    sourceTitle: d.sourceTitle,
    rawText: d.rawText,
    quantity: qtyOf(d) ?? 1,
    unitCostKopecks: costOf(d) ?? 0,
    action: d.action,
    productId: d.action === 'add_stock' ? (d.product?.id ?? null) : null,
    suggestedProductId: d.suggested?.id ?? null,
    matchKind: d.matchKind,
    platform,
    generation: d.platform === 'PS3' || d.platform === 'PS4' || d.platform === 'PS5' ? d.platform : null,
    productType: d.productType,
    condition: d.condition,
    genreName: d.productType === 'game' ? d.genreName.trim() || null : null,
    salePriceKopecks: saleOf(d),
    imageUrl: d.imageUrl.trim() || null,
    publish: d.publish,
  };
}

export function AdminReceiptEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [header, setHeader] = useState({ supplierName: '', documentNumber: '', documentDate: '', note: '' });
  const [items, setItems] = useState<Draft[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | 'save' | 'apply' | 'delete'>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'info' | 'success'; text: string } | null>(null);
  const [serverErrors, setServerErrors] = useState<Record<number, string>>({});
  const [dirty, setDirty] = useState(false);
  const [markup, setMarkup] = useState('40');
  const [rounding, setRounding] = useState<PriceRounding>('90');
  const [genres, setGenres] = useState<{ id: number; name: string }[]>([]);
  const topRef = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    setLoadError(null);
    api<{ receipt: Receipt }>(`/api/admin/receipts/${encodeURIComponent(id ?? '')}`)
      .then(({ receipt: r }) => {
        setReceipt(r);
        setHeader({ supplierName: r.supplierName, documentNumber: r.documentNumber, documentDate: r.documentDate, note: r.note });
        setItems(r.items.map(i => toDraft(i, r.discPhoto)));
        setDirty(false);
      })
      .catch((e: Error) => setLoadError(e.message));
  }, [id]);

  useEffect(() => {
    load();
    api<{ genres: { id: number; name: string }[] }>('/api/admin/genres')
      .then((r) => setGenres(r.genres))
      .catch(() => undefined);
  }, [load]);

  const update = (key: string, patch: Partial<Draft>) => {
    setItems((list) => list.map((d) => (d.key === key ? { ...d, ...patch } : d)));
    setDirty(true);
  };

  const totals = useMemo(() => {
    let cost = 0;
    let units = 0;
    let created = 0;
    let restocked = 0;
    let noCover = 0;
    let problems = 0;
    for (const d of items) {
      if (d.action === 'skip') continue;
      const q = qtyOf(d) ?? 0;
      cost += q * (costOf(d) ?? 0);
      units += q;
      if (d.action === 'create') {
        created++;
        if (!d.imageUrl.trim()) noCover++;
      } else restocked++;
      if (draftProblems(d).length) problems++;
    }
    return { cost, units, created, restocked, noCover, problems };
  }, [items]);

  if (loadError) return <ErrorBox message={loadError} onRetry={load} />;
  if (!receipt) return <Loading />;

  const readOnly = receipt.status === 'applied';

  async function save(silent = false): Promise<boolean> {
    setBusy('save');
    setMessage(null);
    try {
      const r = await api<{ receipt: Receipt }>(`/api/admin/receipts/${receipt!.id}`, {
        method: 'PUT',
        body: { ...header, items: items.map(toPayload) },
      });
      setReceipt(r.receipt);
      setItems(r.receipt.items.map(i => toDraft(i, r.receipt.discPhoto)));
      setDirty(false);
      if (!silent) setMessage({ kind: 'success', text: 'Черновик сохранён' });
      return true;
    } catch (e) {
      setMessage({ kind: 'error', text: (e as Error).message });
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function apply() {
    setServerErrors({});
    if (totals.problems > 0) {
      setMessage({ kind: 'error', text: `Заполните недостающие поля в ${totals.problems} ${plural(totals.problems, 'позиции', 'позициях', 'позициях')} (отмечены красным).` });
      topRef.current?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    const lines = [
      `Провести поступление №${receipt!.id}?`,
      `Пополнить: ${totals.restocked}, создать новых: ${totals.created}, всего ${totals.units} шт.`,
      totals.noCover ? `Без обложки: ${totals.noCover} нов. товар(ов).` : '',
      'Отменить проведение будет нельзя.',
    ].filter(Boolean);
    if (!(await confirmDialog(lines.join('\n')))) return;
    if (!(await save(true))) return;
    setBusy('apply');
    try {
      const r = await api<{ result: { restocked: number; created: number; units: number; hiddenWithoutCover: number }; receipt: Receipt }>(
        `/api/admin/receipts/${receipt!.id}/apply`,
        { method: 'POST' },
      );
      haptic('success');
      setReceipt(r.receipt);
      setItems(r.receipt.items.map(i => toDraft(i, r.receipt.discPhoto)));
      setMessage({
        kind: 'success',
        text:
          `Готово: пополнено ${r.result.restocked}, создано ${r.result.created}, всего ${r.result.units} шт.` +
          (r.result.hiddenWithoutCover ? ` Скрыто до добавления обложки: ${r.result.hiddenWithoutCover}.` : ''),
      });
      window.scrollTo(0, 0);
    } catch (e) {
      if (e instanceof ApiError && Array.isArray(e.details?.items)) {
        const errs: Record<number, string> = {};
        for (const it of e.details.items as { position: number; message: string }[]) errs[it.position] = it.message;
        setServerErrors(errs);
      }
      setMessage({ kind: 'error', text: (e as Error).message });
      haptic('error');
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!(await confirmDialog('Удалить черновик поступления? Остатки не изменятся.'))) return;
    setBusy('delete');
    try {
      await api(`/api/admin/receipts/${receipt!.id}`, { method: 'DELETE' });
      navigate('/admin/receipts', { replace: true });
    } catch (e) {
      setMessage({ kind: 'error', text: (e as Error).message });
      setBusy(null);
    }
  }

  function fillPrices(onlyEmpty: boolean) {
    const pct = Number(markup.replace(',', '.'));
    if (!Number.isFinite(pct) || pct < 0 || pct > 1000) {
      setMessage({ kind: 'error', text: 'Наценка — число от 0 до 1000' });
      return;
    }
    setItems((list) =>
      list.map((d) => {
        const c = costOf(d);
        if (d.action !== 'create' || c === null || c === 0 || (onlyEmpty && d.sale.trim())) return d;
        return { ...d, sale: kopecksToInput(priceWithMarkup(c, pct, rounding)) };
      }),
    );
    setDirty(true);
    setMessage({ kind: 'info', text: 'Цены продажи для новых товаров рассчитаны — проверьте их.' });
  }

  return (
    <div className="stack" ref={topRef}>
      <div className="card stack">
        <div className="order-head">
          <h1 className="page-title">Поступление №{receipt.id}</h1>
          <span className={`badge ${readOnly ? 'badge-success' : 'badge-warning'}`}>{readOnly ? 'Проведено' : 'Черновик'}</span>
        </div>
        {readOnly && receipt.appliedAt && <div className="muted small">Проведено {formatDate(receipt.appliedAt)}. Остатки и цены обновлены.</div>}
        {!readOnly && <div className="muted small">Остатки изменятся только после нажатия «Провести».</div>}

        <label className="field">
          <span className="label">Поставщик</span>
          <input className="input" value={header.supplierName} disabled={readOnly} onChange={(e) => (setHeader({ ...header, supplierName: e.target.value }), setDirty(true))} />
        </label>
        <div className="row">
          <label className="field">
            <span className="label">№ накладной</span>
            <input className="input" value={header.documentNumber} disabled={readOnly} onChange={(e) => (setHeader({ ...header, documentNumber: e.target.value }), setDirty(true))} />
          </label>
          <label className="field">
            <span className="label">Дата</span>
            <input className="input" value={header.documentDate} disabled={readOnly} onChange={(e) => (setHeader({ ...header, documentDate: e.target.value }), setDirty(true))} />
          </label>
        </div>
        {receipt.hasFile && <PdfLink id={receipt.id} name={receipt.originalFilename} />}
        {receipt.warnings.map((w) => (
          <div key={w} className="notice notice-warning">
            ⚠️ {w}
          </div>
        ))}
        <div className="receipt-totals">
          <span>
            Позиций: <b>{items.filter((d) => d.action !== 'skip').length}</b> · {totals.units} шт.
          </span>
          <span>
            Закупка: <b>{formatRub(totals.cost)}</b>
            {receipt.documentTotalKopecks !== null && <span className="muted"> (по накладной {formatRub(receipt.documentTotalKopecks)})</span>}
          </span>
        </div>
      </div>

      {message && <div className={`notice notice-${message.kind === 'success' ? 'info' : message.kind}`}>{message.text}</div>}

      {!readOnly && totals.created > 0 && (
        <div className="card stack">
          <div className="section-title">Цены продажи для новых товаров</div>
          <div className="row">
            <label className="field">
              <span className="label">Наценка, %</span>
              <input className="input" inputMode="decimal" value={markup} onChange={(e) => setMarkup(e.target.value)} />
            </label>
            <label className="field">
              <span className="label">Округлить</span>
              <select className="input" value={rounding} onChange={(e) => setRounding(e.target.value as PriceRounding)}>
                <option value="90">до …90 ₽</option>
                <option value="100">до 100 ₽</option>
                <option value="10">до 10 ₽</option>
                <option value="1">до 1 ₽</option>
              </select>
            </label>
          </div>
          <div className="row">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => fillPrices(true)}>
              Заполнить пустые
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => fillPrices(false)}>
              Пересчитать все
            </button>
          </div>
          <span className="muted small">Цена продажи — ваша цена для покупателей. Закупочную видят только администраторы.</span>
        </div>
      )}

      {items.map((d, idx) => (
        <ItemCard
          key={d.key}
          d={d}
          index={idx}
          readOnly={readOnly}
          genres={genres}
          serverError={serverErrors[idx + 1]}
          onChange={(patch) => update(d.key, patch)}
          onRemove={() => {
            setItems((list) => list.filter((x) => x.key !== d.key));
            setDirty(true);
          }}
        />
      ))}

      {!readOnly && (
        <>
          <button
            type="button"
            className="btn btn-secondary btn-block"
            onClick={() => {
              setItems((list) => [...list, emptyDraft()]);
              setDirty(true);
            }}
          >
            + Добавить позицию
          </button>
          <button type="button" className="btn btn-secondary btn-block" disabled={busy !== null || !dirty} onClick={() => void save()}>
            {busy === 'save' ? 'Сохранение…' : dirty ? 'Сохранить черновик' : 'Черновик сохранён'}
          </button>
          <button type="button" className="btn btn-danger btn-block" disabled={busy !== null} onClick={remove}>
            Удалить черновик
          </button>
          <BottomAction
            text={totals.problems ? `Провести (не заполнено: ${totals.problems})` : 'Провести поступление'}
            onClick={() => void apply()}
            disabled={busy !== null || items.length === 0}
            loading={busy === 'apply'}
          />
        </>
      )}
      {readOnly && (
        <Link to="/admin/receipts" className="btn btn-secondary btn-block">
          ← Ко всем поступлениям
        </Link>
      )}
    </div>
  );
}

function PdfLink({ id, name }: { id: number; name: string | null }) {
  const [error, setError] = useState<string | null>(null);
  async function open() {
    setError(null);
    try {
      const headers: Record<string, string> = {};
      const init = getInitData();
      if (init) headers.Authorization = `tma ${init}`;
      const s = adminSession.get();
      if (s) headers['X-Admin-Session'] = s;
      const res = await fetch(`/api/admin/receipts/${id}/file`, { headers });
      if (!res.ok) throw new Error('Файл недоступен');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = name ?? `receipt-${id}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <span className="small">
      <button type="button" className="link-btn" onClick={open}>
        📄 {name ?? 'накладная.pdf'}
      </button>
      {error && <span className="field-error"> {error}</span>}
    </span>
  );
}

interface CardProps {
  d: Draft;
  index: number;
  readOnly: boolean;
  genres: { id: number; name: string }[];
  serverError?: string;
  onChange: (patch: Partial<Draft>) => void;
  onRemove: () => void;
}

function ItemCard({ d, index, readOnly, genres, serverError, onChange, onRemove }: CardProps) {
  const [uploading, setUploading] = useState(false);
  const [imgError, setImgError] = useState<string | null>(null);
  const problems = draftProblems(d);
  const q = qtyOf(d);
  const c = costOf(d);
  const s = saleOf(d);
  const skip = d.action === 'skip';

  async function upload(file: File) {
    setUploading(true);
    setImgError(null);
    try {
      onChange({ imageUrl: await uploadImage(file) });
    } catch (e) {
      setImgError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  const coverProduct = {
    title: d.title || 'Без названия',
    platform: d.platform === 'switch' ? ('switch' as const) : ('playstation' as const),
    generation: d.platform === 'PS3' || d.platform === 'PS4' || d.platform === 'PS5' ? d.platform : null,
    imageUrl: d.imageUrl || (d.action === 'add_stock' ? (d.product?.imageUrl ?? null) : null),
  };

  return (
    <div className={`card stack receipt-item ${skip ? 'is-skipped' : ''} ${!readOnly && (problems.length || serverError) ? 'has-problem' : ''}`}>
      <div className="order-head">
        <span className="muted small">Позиция {index + 1}</span>
        {!readOnly && (
          <button type="button" className="link-btn small" onClick={onRemove}>
            Убрать
          </button>
        )}
      </div>
      {!skip && <label className="field">Артикул
        <input className="input" value={d.sku} maxLength={64} disabled={readOnly} onChange={e => onChange({ sku: e.target.value })}
          placeholder={d.action === 'add_stock' || readOnly ? d.product?.sku : 'Присвоится при проведении'} />
      </label>}
      {d.rawText && <div className="muted small raw-line">{d.rawText}</div>}

      <label className="field">
        <span className="label">Название</span>
        <input className="input" value={d.title} disabled={readOnly} maxLength={150} onChange={(e) => onChange({ title: e.target.value })} />
      </label>

      <div className="row">
        <label className="field">
          <span className="label">Кол-во, шт.</span>
          <input className="input" inputMode="numeric" value={d.qty} disabled={readOnly} aria-invalid={!skip && !q} onChange={(e) => onChange({ qty: e.target.value })} />
        </label>
        <label className="field">
          <span className="label">Закупка за шт., ₽</span>
          <input className="input" inputMode="decimal" value={d.cost} disabled={readOnly} aria-invalid={!skip && c === null} onChange={(e) => onChange({ cost: e.target.value })} />
        </label>
      </div>

      {!readOnly && (
        <div className="segmented segmented-3" role="radiogroup" aria-label="Что сделать с позицией">
          {(
            [
              ['add_stock', 'Пополнить'],
              ['create', 'Новый товар'],
              ['skip', 'Пропустить'],
            ] as const
          ).map(([v, label]) => (
            <label key={v} className={d.action === v ? 'active' : ''}>
              <input type="radio" name={`action-${d.key}`} checked={d.action === v} onChange={() => onChange({ action: v, sku: '', product: v === 'add_stock' ? (d.product ?? d.suggested) : d.product })} />
              {label}
            </label>
          ))}
        </div>
      )}

      {d.action === 'add_stock' && (
        <RestockPanel d={d} readOnly={readOnly} q={q} c={c} s={s} onChange={onChange} />
      )}

      {d.action === 'create' && (
        <>
          {!readOnly && d.suggested && (
            <div className="notice notice-info small">
              Похоже на товар «{d.suggested.title}» ({platformLabel(d.suggested)}, остаток {d.suggested.stock}).{' '}
              <button type="button" className="link-btn" onClick={() => onChange({ action: 'add_stock', sku: '', product: d.suggested, matchKind: 'manual' })}>
                Пополнить его
              </button>
            </div>
          )}
          <ProductTypeSelect value={d.productType} onChange={v => v && onChange({ productType: v, ...(isPlayStationService(v) && { platform: 'playstation', condition: 'new' }) })} disabled={readOnly} />
          <div className="row">
            <label className="field">
              <span className="label">Платформа</span>
              <select className="input" value={d.platform} disabled={readOnly} aria-invalid={!d.platform} onChange={(e) => onChange({ platform: e.target.value as PlatformKey })}>
                <option value="">—</option>
                <option value="playstation">PlayStation · без поколения</option>
                <option value="PS3">PlayStation 3</option>
                <option value="PS5">PlayStation 5</option>
                <option value="PS4">PlayStation 4</option>
                {!isPlayStationService(d.productType) && <option value="switch">Nintendo Switch 2</option>}
              </select>
            </label>
            <label className="field">
              <span className="label">Состояние</span>
              <select className="input" value={d.condition} disabled={readOnly || isPlayStationService(d.productType)} onChange={(e) => onChange({ condition: e.target.value as Condition })}>
                {(['new', 'used'] as const).map((v) => (
                  <option key={v} value={v}>
                    {CONDITION_LABEL[v]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span className="label">Цена продажи, ₽</span>
              <input className="input" inputMode="decimal" value={d.sale} disabled={readOnly} aria-invalid={!s} placeholder="Ваша цена" onChange={(e) => onChange({ sale: e.target.value })} />
            </label>
            {d.productType === 'game' && <label className="field">
              <span className="label">Жанр</span>
              <input className="input" list="receipt-genres" value={d.genreName} disabled={readOnly} maxLength={50} onChange={(e) => onChange({ genreName: e.target.value })} />
            </label>}
          </div>
          <PriceLine sale={s} cost={c} />
          <datalist id="receipt-genres">
            {genres.map((g) => (
              <option key={g.id} value={g.name} />
            ))}
          </datalist>
          <div className="cover-edit">
            <Cover product={coverProduct} size="thumb" />
            <div className="stack">
              {!readOnly && (
                <>
                  <label className="btn btn-secondary btn-sm file-btn">
                    {uploading ? 'Загрузка…' : d.imageUrl ? 'Заменить обложку' : '📷 Добавить обложку'}
                    <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
                  </label>
                  <input className="input input-sm" value={d.imageUrl} placeholder="или ссылка https://…" onChange={(e) => onChange({ imageUrl: e.target.value })} aria-label="Ссылка на обложку" />
                </>
              )}
              {imgError && <span className="field-error">{imgError}</span>}
              {!d.imageUrl && <span className="small text-warning">Нет обложки</span>}
            </div>
          </div>
          <label className="check">
            <input type="checkbox" checked={d.publish} disabled={readOnly} onChange={(e) => onChange({ publish: e.target.checked })} />
            Сразу показать в каталоге
          </label>
          {readOnly && d.product && (
            <Link to={`/admin/products/${d.product.id}`} className="small">
              Открыть товар →
            </Link>
          )}
        </>
      )}

      {!readOnly && problems.length > 0 && <div className="field-error">Не заполнено: {problems.join(', ')}</div>}
      {serverError && <div className="field-error">{serverError}</div>}
    </div>
  );
}

function PriceLine({ sale, cost }: { sale: number | null; cost: number | null }) {
  if (!sale || !cost) return null;
  return (
    <span className={`small ${sale < cost ? 'text-danger' : 'muted'}`}>
      Наценка {markupLabel(sale, cost)} · прибыль с единицы {formatRub(sale - cost)}
      {sale < cost ? ' — продажа дешевле закупки!' : ''}
    </span>
  );
}

function RestockPanel({
  d,
  readOnly,
  q,
  c,
  s,
  onChange,
}: {
  d: Draft;
  readOnly: boolean;
  q: number | null;
  c: number | null;
  s: number | null;
  onChange: (patch: Partial<Draft>) => void;
}) {
  const [picking, setPicking] = useState(!d.product);
  const p = d.product;

  if (!p || (picking && !readOnly)) {
    return (
      <ProductPicker
        initialQuery={d.title}
        suggested={d.suggested}
        onPick={(prod) => {
          onChange({ product: prod, sku: prod.id === p?.id ? d.sku : '', matchKind: 'manual' });
          setPicking(false);
        }}
        onCancel={p ? () => setPicking(false) : undefined}
      />
    );
  }

  const avgCost =
    q && c !== null ? (p.purchasePriceKopecks === null || p.stock <= 0 ? c : Math.round((p.stock * p.purchasePriceKopecks + q * c) / (p.stock + q))) : null;
  const effectiveSale = s ?? p.priceKopecks;

  return (
    <div className="restock">
      <div className="restock-product">
        <Cover product={p} size="thumb" />
        <div className="stack-tight">
          <Link to={`/admin/products/${p.id}`} className="cart-row-title">
            {p.title}
          </Link>
          <span className="muted small">
            {platformLabel(p)}
            {!p.isActive && ' · скрыт'}
            {d.matchKind === 'alias' && ' · сопоставлено ранее'}
            {d.matchKind === 'exact' && ' · совпадение по названию'}
          </span>
          {!readOnly && (
            <button type="button" className="link-btn small" onClick={() => setPicking(true)}>
              Выбрать другой товар
            </button>
          )}
        </div>
      </div>
      {!readOnly && (
        <ul className="summary small">
          <li>
            <span>Остаток</span>
            <span>
              {p.stock} → <b>{p.stock + (q ?? 0)}</b>
            </span>
          </li>
          <li>
            <span>Закупка (средняя)</span>
            <span>
              {p.purchasePriceKopecks !== null ? formatRub(p.purchasePriceKopecks) : '—'} → <b>{avgCost !== null ? formatRub(avgCost) : '—'}</b>
            </span>
          </li>
          <li>
            <span>Продажа</span>
            <span>
              <b>{formatRub(effectiveSale)}</b>
              {avgCost ? ` (${markupLabel(effectiveSale, avgCost)})` : ''}
            </span>
          </li>
        </ul>
      )}
      {!readOnly && (
        <label className="field">
          <span className="label">Новая цена продажи, ₽ (необязательно)</span>
          <input className="input" inputMode="decimal" value={d.sale} placeholder={`Оставить ${kopecksToInput(p.priceKopecks)}`} onChange={(e) => onChange({ sale: e.target.value })} />
        </label>
      )}
    </div>
  );
}

function ProductPicker({
  initialQuery,
  suggested,
  onPick,
  onCancel,
}: {
  initialQuery: string;
  suggested: ReceiptProductBrief | null;
  onPick: (p: ReceiptProductBrief) => void;
  onCancel?: () => void;
}) {
  const [q, setQ] = useState(() => initialQuery.replace(/[([].*$/, '').split(' ').slice(0, 3).join(' '));
  const [results, setResults] = useState<AdminProduct[] | null>(null);

  useEffect(() => {
    if (q.trim().length < 2) {
      setResults(null);
      return;
    }
    const t = setTimeout(() => {
      api<{ products: AdminProduct[] }>('/api/admin/products', { query: { q } })
        .then((r) => setResults(r.products.slice(0, 8)))
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const brief = (p: AdminProduct): ReceiptProductBrief => ({
    id: p.id,
    sku: p.sku,
    title: p.title,
    platform: p.platform,
    generation: p.generation,
    stock: p.stock,
    priceKopecks: p.priceKopecks,
    purchasePriceKopecks: p.purchasePriceKopecks,
    imageUrl: p.imageUrl,
    isActive: p.isActive,
  });

  return (
    <div className="picker stack">
      <span className="label">Какой товар пополнить?</span>
      {suggested && (
        <button type="button" className="picker-option" onClick={() => onPick(suggested)}>
          <b>{suggested.title}</b>
          <span className="muted small">
            Похожий · {platformLabel(suggested)} · остаток {suggested.stock}
          </span>
        </button>
      )}
      <input className="input" type="search" value={q} placeholder="Поиск по названию" onChange={(e) => setQ(e.target.value)} aria-label="Поиск товара" />
      {results?.length === 0 && <span className="muted small">Ничего не найдено. Можно выбрать «Новый товар».</span>}
      {results?.map((p) => (
        <button key={p.id} type="button" className="picker-option" onClick={() => onPick(brief(p))}>
          <b>{p.title}</b>
          <span className="muted small">
            {platformLabel(p)} · остаток {p.stock} · {formatRub(p.priceKopecks)}
          </span>
        </button>
      ))}
      {onCancel && (
        <button type="button" className="link-btn small" onClick={onCancel}>
          Отмена
        </button>
      )}
    </div>
  );
}
