import { useState } from 'react';
import { shortPlatform } from '../labels';
import type { Product } from '../types';

interface Props {
  product: Pick<Product, 'title' | 'platform' | 'generation' | 'imageUrl'>;
  size?: 'card' | 'large' | 'thumb';
}

/** Обложка игры; если картинки нет или она не загрузилась — аккуратная заглушка без чужих логотипов. */
export function Cover({ product, size = 'card' }: Props) {
  const [failed, setFailed] = useState(false);
  const cls = `cover cover-${size} cover-${product.platform}`;
  if (product.imageUrl && !failed) {
    return (
      <div className={cls}>
        <img
          src={product.imageUrl}
          alt={`Обложка: ${product.title}`}
          loading={size === 'large' ? 'eager' : 'lazy'}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      </div>
    );
  }
  return (
    <div className={`${cls} cover-placeholder`} role="img" aria-label={`Нет обложки: ${product.title}`}>
      <span className="cover-platform">{shortPlatform(product)}</span>
      {size !== 'thumb' && <span className="cover-title">{product.title}</span>}
    </div>
  );
}
