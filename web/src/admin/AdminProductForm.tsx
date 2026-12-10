import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { Cover } from '../components/Cover';
import { ErrorBox, Loading } from '../components/States';
import { formatRub, kopecksToInput, markupLabel, parseRubToKopecks } from '../format';
import { confirmDialog } from '../telegram';
import type { AdminProduct, Condition, Generation, Platform } from '../types';
import { uploadImage } from './upload';

import { ProductTypeSelect } from '../components/ProductTypeSelect';
import { isPlayStationService, type ProductType } from '../productTypes';

interface FormState {
  productType: ProductType;
  clearance: boolean;
  originalPrice: string;
  sku: string;
  title: string;
  platform: Platform;
  generation: Generation | '';
  genreName: string;
  condition: Condition;
  price: string;
  cost: string;
  stock: string;
  description: string;
  keywords: string;
  imageUrl: string;
  isActive: boolean;
}

const EMPTY: FormState = {
  clearance: false,
  originalPrice: '',
  sku: '',
  title: '',
  productType: 'game',
  platform: 'playstation',
  generation: 'PS5',
  genreName: '',
  condition: 'new',
  price: '',
  cost: '',
  stock: '1',
  description: '',
  keywords: '',
  imageUrl: '',
  isActive: true,
};

export function AdminProductForm() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const [form, setForm] = useState<FormState | null>(isNew ? EMPTY : null);
  const [isDemo, setIsDemo] = useState(false);
  const [genres, setGenres] = useState<{ id: number; name: string }[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [details,setDetails] = useState({model:'',storage:'',kit:'',defects:'',warranty:'',photos:[] as string[]});

  useEffect(() => {
    api<{ genres: { id: number; name: string }[] }>('/api/admin/genres')
      .then((r) => setGenres(r.genres))
      .catch(() => undefined);
    if (isNew) return;
    api<{ product: AdminProduct }>(`/api/admin/products/${encodeURIComponent(id)}`)
      .then(({ product: p }) => {
        setIsDemo(p.isDemo);
        setDetails({model:"",storage:"",kit:"",defects:"",warranty:"",photos:[],...p.consoleDetails});
        setForm({
          clearance: p.originalPriceKopecks != null,
          originalPrice: p.originalPriceKopecks ? kopecksToInput(p.originalPriceKopecks) : '',
          sku: p.sku,
          title: p.title,
          productType: p.productType,
          platform: p.platform,
          generation: p.generation ?? '',
          genreName: p.genre?.name ?? '',
          condition: p.condition,
          price: kopecksToInput(p.priceKopecks),
          cost: p.purchasePriceKopecks === null ? '' : kopecksToInput(p.purchasePriceKopecks),
          stock: String(p.stock),
          description: p.description,
          keywords: p.searchKeywords,
          imageUrl: p.imageUrl ?? '',
          isActive: p.isActive,
        });
      })
      .catch((e: Error) => setLoadError(e.message));
  }, [id, isNew]);

  if (loadError) return <ErrorBox message={loadError} />;
  if (!form) return <Loading />;

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  async function upload(file: File) {
    setUploading(true);
    try {
      set('imageUrl', await uploadImage(file));
      setErrors(({ imageUrl: _drop, ...rest }) => rest);
    } catch (e) {
      setErrors((er) => ({ ...er, imageUrl: (e as Error).message }));
    } finally {
      setUploading(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const errs: Record<string, string> = {};
    const priceKopecks = parseRubToKopecks(form.price);
    const purchasePriceKopecks = form.cost.trim() ? parseRubToKopecks(form.cost) : null;
    if (form.cost.trim() && purchasePriceKopecks === null) errs.purchasePriceKopecks = 'Цена в рублях, например 1800';
    const stock = /^\d{1,6}$/.test(form.stock.trim()) ? Number(form.stock.trim()) : null;
    if (!form.title.trim()) errs.title = 'Укажите название';
    if (priceKopecks === null) errs.priceKopecks = 'Цена в рублях, например 2990 или 2990,50';
    if (stock === null) errs.stock = 'Целое число от 0';
    if (form.platform === 'playstation' && !form.generation && ['game', 'console'].includes(form.productType)) errs.generation = 'Выберите поколение';
    const originalPriceKopecks = form.clearance ? parseRubToKopecks(form.originalPrice) : null;
    if (form.clearance) {
      if (!originalPriceKopecks || originalPriceKopecks <= (priceKopecks ?? 0)) errs.originalPriceKopecks = 'Укажите цену выше цены продажи';
      if (!details.defects.trim()) errs.defects = 'Опишите причину уценки';
    }
    setErrors(errs);
    if (Object.keys(errs).length) return;

    setBusy(true);
    setFormError(null);
    const body = {
      sku: form.sku.trim(),
      title: form.title,
      originalPriceKopecks,
      consoleDetails: form.productType === 'console' || form.clearance ? details : undefined,
      productType: form.productType,
      platform: form.platform,
      generation: form.platform === 'playstation' ? form.generation || null : null,
      genreName: form.productType === 'game' ? form.genreName || null : null,
      condition: form.condition,
      priceKopecks,
      purchasePriceKopecks,
      stock,
      description: form.description,
      searchKeywords: form.keywords,
      imageUrl: form.imageUrl.trim() || null,
      isActive: form.isActive,
    };
    try {
      if (isNew) await api('/api/admin/products', { body });
      else await api(`/api/admin/products/${id}`, { method: 'PUT', body });
      navigate('/admin', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.details?.fields) setErrors(err.details.fields);
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!(await confirmDialog('Удалить товар? Если он есть в заказах, он будет скрыт из каталога, а история заказов сохранится.'))) return;
    setBusy(true);
    try {
      await api(`/api/admin/products/${id}`, { method: 'DELETE' });
      navigate('/admin', { replace: true });
    } catch (e) {
      setFormError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="card form" onSubmit={submit} noValidate>
      <h1 className="page-title">{isNew ? 'Новый товар' : 'Редактирование'}</h1>
      {isDemo && <div className="notice notice-warning">Это тестовый товар. Замените данные реальными или удалите его.</div>}

      <label className="check"><input type="checkbox" checked={form.clearance} onChange={e => set('clearance', e.target.checked)} />Разместить в разделе «Уценка»</label>
      {form.clearance && <label className="field">Цена до уценки, ₽
        <input className="input" inputMode="decimal" value={form.originalPrice} onChange={e => set('originalPrice', e.target.value)} />
        {errors.originalPriceKopecks && <span className="field-error">{errors.originalPriceKopecks}</span>}
      </label>}
      {(form.productType === 'console' || form.clearance) && <fieldset className="field"><legend>{form.clearance ? 'Состояние уценённого товара' : 'Этот экземпляр консоли'}</legend>
        {([['model','Модель и ревизия'],['storage','Накопитель'],['kit','Комплектация'],['defects','Следы использования и дефекты'],['warranty','Гарантия']] as const).filter(([k]) => form.productType === 'console' || k === 'defects').map(([k,label])=><label className="field" key={k}>{label}<input className="input" value={details[k]} onChange={e=>setDetails({...details,[k]:e.target.value})}/></label>)}
        {errors.defects && <span className="field-error">{errors.defects}</span>}
        <label>Фотографии экземпляра (до 10)<input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={uploading} onChange={async e=>{
          const files=Array.from(e.target.files ?? []); e.target.value='';
          if(files.length+details.photos.length>10){setFormError('Можно добавить до 10 фотографий');return;}
          setUploading(true);setFormError(null);
          try {for(const file of files){const url=await uploadImage(file);setDetails(d=>({...d,photos:[...d.photos,url]}));}}
          catch(err){setFormError((err as Error).message);}finally{setUploading(false);}
        }}/></label>
        {details.photos.map((url,i)=><div key={url}><img src={url} alt={'Фото '+(i+1)} width="96"/> <button type="button" onClick={()=>setDetails({...details,photos:details.photos.filter((_,n)=>n!==i)})}>Убрать</button></div>)}
      </fieldset>}
      <ProductTypeSelect value={form.productType} onChange={v => {
        if (v) setForm({ ...form, productType: v, ...(isPlayStationService(v) && { platform: 'playstation', generation: '', condition: 'new' }) });
      }} />
      <label className="field">
        <span className="label">Название *</span>
        <input className="input" value={form.title} onChange={(e) => set('title', e.target.value)} maxLength={150}
          placeholder={form.productType === 'console' ? 'Например, PS3 Super Slim 500 ГБ' : undefined} />
        {errors.title && <span className="field-error">{errors.title}</span>}
      </label>

      <label className="field">Артикул
        <input className="input" value={form.sku} maxLength={64} placeholder="Присвоится автоматически" onChange={e => set('sku', e.target.value)} />
      </label>
      <div className="row">
        <label className="field">
          <span className="label">Платформа *</span>
          <select className="input" value={form.platform} disabled={isPlayStationService(form.productType)} onChange={(e) => set('platform', e.target.value as Platform)}>
            <option value="playstation">PlayStation</option>
            <option value="switch">Nintendo Switch 2</option>
          </select>
        </label>
        {form.platform === 'playstation' && (
          <label className="field">
            <span className="label">Поколение{['game', 'console'].includes(form.productType) ? ' *' : ''}</span>
            <select className="input" value={form.generation} onChange={(e) => set('generation', e.target.value as Generation)}>
              <option value="">—</option>
              <option value="PS3">PS3</option>
              <option value="PS4">PS4</option>
              <option value="PS5">PS5</option>
            </select>
            {errors.generation && <span className="field-error">{errors.generation}</span>}
          </label>
        )}
      </div>

      <div className="row">
        {form.productType === 'game' && <label className="field">
          <span className="label">Жанр</span>
          <input className="input" list="genres" value={form.genreName} onChange={(e) => set('genreName', e.target.value)} maxLength={50} placeholder="Например, Гонки" />
          <datalist id="genres">
            {genres.map((g) => (
              <option key={g.id} value={g.name} />
            ))}
          </datalist>
        </label>}
        {!isPlayStationService(form.productType) && <label className="field">
          <span className="label">Состояние *</span>
          <select className="input" value={form.condition} onChange={(e) => set('condition', e.target.value as Condition)}>
            <option value="new">Новый</option>
            <option value="used">Б/у</option>
          </select>
        </label>}
      </div>

      <div className="row">
        <label className="field">
          <span className="label">Цена продажи, ₽ *</span>
          <input className="input" inputMode="decimal" value={form.price} onChange={(e) => set('price', e.target.value)} placeholder="2990" />
          {errors.priceKopecks && <span className="field-error">{errors.priceKopecks}</span>}
        </label>
        <label className="field">
          <span className="label">Закупочная цена, ₽</span>
          <input className="input" inputMode="decimal" value={form.cost} onChange={(e) => set('cost', e.target.value)} placeholder="—" />
          {errors.purchasePriceKopecks && <span className="field-error">{errors.purchasePriceKopecks}</span>}
        </label>
      </div>
      <MarginHint price={form.price} cost={form.cost} />

      <div className="row">
        <label className="field">
          <span className="label">В наличии, шт. *</span>
          <input className="input" inputMode="numeric" value={form.stock} onChange={(e) => set('stock', e.target.value)} />
          {errors.stock && <span className="field-error">{errors.stock}</span>}
        </label>
      </div>

      <label className="field">
        <span className="label">Описание</span>
        <textarea className="input" rows={4} value={form.description} onChange={(e) => set('description', e.target.value)} maxLength={3000} />
      </label>

      <label className="field">
        <span className="label">Слова для поиска</span>
        <input className="input" value={form.keywords} onChange={(e) => set('keywords', e.target.value)} maxLength={300} placeholder="гта, колда, русское название" />
        <span className="muted small">Сокращения и сленг, по которым покупатели ищут товар. В каталоге не показываются.</span>
      </label>

      <div className="field">
        <span className="label">Обложка</span>
        <div className="cover-edit">
          <Cover product={{ title: form.title || 'Без названия', platform: form.platform, generation: form.generation || null, imageUrl: form.imageUrl || null }} size="thumb" />
          <div className="stack">
            <input className="input" value={form.imageUrl} onChange={(e) => set('imageUrl', e.target.value)} placeholder="https://… или загрузите файл" aria-label="URL обложки" />
            <label className="btn btn-secondary btn-sm file-btn">
              {uploading ? 'Загрузка…' : 'Загрузить файл (JPEG/PNG/WebP, до 5 МБ)'}
              <input type="file" disabled={uploading} accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            </label>
          </div>
        </div>
        {errors.imageUrl && <span className="field-error">{errors.imageUrl}</span>}
        <span className="muted small">Используйте свои фотографии или изображения, на которые у вас есть права.</span>
      </div>

      <label className="check">
        <input type="checkbox" checked={form.isActive} onChange={(e) => set('isActive', e.target.checked)} />
        Показывать в каталоге
      </label>

      {formError && <div className="notice notice-error">{formError}</div>}

      <button type="submit" className="btn btn-primary btn-block" disabled={busy || uploading}>
        {busy ? 'Сохранение…' : 'Сохранить'}
      </button>
      {!isNew && (
        <button type="button" className="btn btn-danger btn-block" disabled={busy} onClick={remove}>
          Удалить товар
        </button>
      )}
    </form>
  );
}

function MarginHint({ price, cost }: { price: string; cost: string }) {
  const p = parseRubToKopecks(price);
  const c = cost.trim() ? parseRubToKopecks(cost) : null;
  if (p === null || c === null || c === 0) {
    return <span className="muted small">Закупочную цену видят только администраторы. При проведении поступлений она пересчитывается как средняя.</span>;
  }
  return (
    <span className={`small ${p < c ? 'text-danger' : 'muted'}`}>
      Наценка {markupLabel(p, c)} · прибыль с единицы {formatRub(p - c)}
      {p < c ? ' — продажа дешевле закупки!' : ''}
    </span>
  );
}
