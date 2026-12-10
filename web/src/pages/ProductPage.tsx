import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useCatalogRefresh } from '../useCatalogRefresh';
import { api, ApiError } from '../api';
import { useCart } from '../cart';
import { BottomAction } from '../components/BottomAction';
import { Cover } from '../components/Cover';
import { ProductPrice, useProductSale } from '../components/ProductPrice';
import { StockText } from '../components/ProductCard';
import { Stepper } from '../components/Stepper';
import { Empty, ErrorBox, Loading } from '../components/States';
import { formatRub } from '../format';
import { CONDITION_LABEL, platformLabel } from '../labels';
import { isPlayStationService, productLabels } from '../productTypes';
import { useShop } from '../shop';
import { WatchControls } from './WatchList';
import { inTelegram, haptic, openSellerChat } from '../telegram';
import type { Product } from '../types';

export function ProductPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const cart = useCart();
  const { config } = useShop();
  const [product, setProduct] = useState<Product | null>(null);
  const sale = useProductSale(product);
  const [error, setError] = useState<{ message: string; notFound: boolean } | null>(null);

  const latest = useRef(0);
  const load = useCallback((background = false) => {
    const request = ++latest.current;
    if (!background) setError(null);
    api<{ product: Product }>(`/api/products/${encodeURIComponent(id ?? '')}`)
      .then((r) => {
        if (request !== latest.current) return;
        setProduct(r.product);
        setError(null);
        cart.syncStock(r.product.id, r.product.stock, r.product.priceKopecks);
      })
      .catch((e: Error) => {
        if (request === latest.current && !background) setError({ message: e.message, notFound: e instanceof ApiError && (e.status === 404 || e.status === 400) });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => {
    load();
    return () => { latest.current++; };
  }, [load]);
  useCatalogRefresh(useCallback(() => load(true), [load]));

  if (error?.notFound) return <Empty icon="🕹️" title="Товар не найден">{<p className="muted">Возможно, его сняли с продажи.</p>}</Empty>;
  if (error) return <ErrorBox message={error.message} onRetry={() => load()} />;
  if (!product) return <Loading />;

  const inCart = cart.quantityOf(product.id);
  const outOfStock = product.stock <= 0;

  return (
    <div className="page product-page">
      <Cover product={product} size="large" />
      <div className="card">
        <div className="badges">
          {product.originalPriceKopecks != null && <span className="badge clearance-badge">Уценка</span>}
          {product.isNew && <span className="badge badge-new">✨ Новое поступление</span>}
          <span className={`badge badge-${product.platform}`}>{platformLabel(product)}</span>
          {!isPlayStationService(product.productType) && <span className="badge">{CONDITION_LABEL[product.condition]}</span>}
          {product.isDemo && <span className="badge badge-demo">Тестовый товар</span>}
        </div>
        <h1 className="product-page-title">{product.title}</h1>
        <ProductPrice original={product.originalPriceKopecks} base={product.priceKopecks} sale={sale} large />
        <StockText stock={product.stock} />
        {inTelegram && <WatchControls key={product.id} id={product.id} stock={product.stock}/>}
        {!!product.parts?.length && <section><h2>Состав комплекта</h2><ul>{product.parts.map(p=><li key={p.title}>{p.title} × {p.quantity}</li>)}</ul>
          {product.parts.reduce((sum,p)=>sum+p.price*p.quantity,0)>(sale?.priceKopecks??product.priceKopecks) &&
          <p>Экономия {formatRub(product.parts.reduce((sum,p)=>sum+p.price*p.quantity,0)-(sale?.priceKopecks??product.priceKopecks))}</p>}</section>}

        <dl className="specs">
          <dt>Артикул</dt><dd>{product.sku}</dd>
          <dt>Платформа</dt>
          <dd>{platformLabel(product)}</dd>
          <dt>Категория</dt>
          <dd>{productLabels[product.productType]}</dd>
          {product.productType === 'game' && <><dt>Жанр</dt><dd>{product.genre?.name ?? '—'}</dd></>}
          {!isPlayStationService(product.productType) && <><dt>Состояние</dt><dd>{CONDITION_LABEL[product.condition]}</dd></>}
          {product.productType === 'game' && <><dt>Формат</dt><dd>{product.platform === 'switch' ? 'Картридж' : 'Диск'}</dd></>}
        </dl>

        {product.description && <p className="description">{product.description}</p>}
        {product.consoleDetails && <>
          {product.originalPriceKopecks != null && <h2 className="section-title">Причина уценки и фото состояния</h2>}
          <dl className="specs">{([['model','Модель'],['storage','Накопитель'],['kit','Комплектация'],['defects','Состояние и дефекты'],['warranty','Гарантия']] as const).map(([key,label])=>product.consoleDetails?.[key] && <div key={key}><dt>{label}</dt><dd>{product.consoleDetails[key]}</dd></div>)}</dl>
          {!!product.consoleDetails.photos?.length && <div className="condition-gallery" aria-label="Фотографии экземпляра">
            {product.consoleDetails.photos.map((url, i) => <a key={url} href={url} target="_blank" rel="noopener noreferrer">
              <img src={url} alt={product.title + ' · состояние, фото ' + (i + 1)} loading="lazy" />
            </a>)}
          </div>}
        </>}

        {inCart > 0 && (
          <div className="in-cart-row">
            <span>В корзине</span>
            <Stepper value={inCart} min={0} max={product.stock} onChange={(v) => cart.setQuantity(product.id, v)} />
          </div>
        )}
        {inCart > 0 && inCart >= product.stock && <p className="muted small">Это всё, что есть в наличии.</p>}

        {config?.sellerUsername && (
          <button type="button" className="btn btn-secondary btn-block" onClick={() => openSellerChat(config.sellerUsername)}>
            💬 Задать вопрос продавцу
          </button>
        )}
      </div>

      <BottomAction
        text={outOfStock ? 'Нет в наличии' : inCart ? `Перейти в корзину · ${cart.count} шт.` : `Добавить в корзину · ${formatRub(sale?.priceKopecks ?? product.priceKopecks)}`}
        disabled={outOfStock}
        onClick={() => {
          if (inCart) navigate('/cart');
          else {
            cart.add(product);
            haptic('success');
          }
        }}
      />
    </div>
  );
}
