import { isPlayStationService, productLabels } from '../productTypes';
import { Link } from 'react-router-dom';
import { useCart } from '../cart';
import { ProductPrice, useProductSale } from './ProductPrice';
import { CONDITION_LABEL, platformLabel } from '../labels';
import { haptic } from '../telegram';
import type { Product } from '../types';
import { Cover } from './Cover';

export function StockText({ stock }: { stock: number }) {
  if (stock <= 0) return <span className="stock stock-out">Нет в наличии</span>;
  return <span className={`stock ${stock <= 2 ? 'stock-low' : ''}`}>В наличии: {stock} шт.</span>;
}

export function ProductCard({ product }: { product: Product }) {
  const cart = useCart();
  const sale = useProductSale(product);
  const inCart = cart.quantityOf(product.id);
  const canAdd = product.stock > 0 && inCart < product.stock;

  return (
    <article className="card product-card">
      <Link to={`/product/${product.id}`} className="product-link">
        <Cover product={product} />
        <div className="product-body">
          <div className="badges">
            {product.originalPriceKopecks != null && <span className="badge clearance-badge">Уценка</span>}
            {product.isNew && <span className="badge badge-new">✨ Новое поступление</span>}
            <span className={`badge badge-${product.platform}`}>{platformLabel(product)}</span>
            {!isPlayStationService(product.productType) && <span className="badge">{CONDITION_LABEL[product.condition]}</span>}
            {product.isDemo && <span className="badge badge-demo">Тестовый товар</span>}
          </div>
          <h3 className="product-title">{product.title}</h3>
          {product.productType !== 'game' && <div className="muted small">{productLabels[product.productType]}</div>}
          {product.productType === 'game' && product.genre && <div className="muted small">{product.genre.name}</div>}
          {(product.originalPriceKopecks ? product.consoleDetails?.defects : product.description) &&
            <p className="product-desc">{product.originalPriceKopecks ? product.consoleDetails?.defects : product.description}</p>}
          <ProductPrice original={product.originalPriceKopecks} base={product.priceKopecks} sale={sale} />
          <StockText stock={product.stock} />
        </div>
      </Link>
      <div className="product-actions">
        <button
          type="button"
          className={`btn btn-block ${inCart ? 'btn-secondary' : 'btn-primary'}`}
          disabled={!canAdd}
          onClick={() => {
            cart.add(product);
            haptic('light');
          }}
        >
          {product.stock <= 0 ? 'Нет в наличии' : inCart ? `В корзине: ${inCart}${canAdd ? ' · ещё' : ''}` : 'Добавить в корзину'}
        </button>
      </div>
    </article>
  );
}
