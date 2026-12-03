import { useEffect, useState } from 'react';
import { formatRub } from '../format';
import type { Product } from '../types';

export function useProductSale(product: Product | null) {
  const sale = product?.sale;
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!sale) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const remaining = Date.parse(sale.expires) - Date.now();
      if (remaining > 0) timer = setTimeout(schedule, Math.min(remaining, 2147483647));
      else refresh(n => n + 1);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [sale]);
  return sale && Date.parse(sale.expires) > Date.now() ? sale : undefined;
}

export function ProductPrice({ base, sale, large = false }: { base: number; sale?: Product['sale']; large?: boolean }) {
  const percent = sale && (sale.percent < 0.5 ? '<1%' : '−' + Math.round(sale.percent) + '%');
  return <div className={'product-prices price' + (large ? ' price-lg' : '')}>
    <span>{formatRub(sale?.priceKopecks ?? base)}</span>
    {sale && <>
      <del aria-label="Старая цена">{formatRub(base)}</del>
      <span className="discount-badge">{percent}</span>
      {sale.fixed && <small className="discount-note">При покупке 1 шт.</small>}
    </>}
  </div>;
}
