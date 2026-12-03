import { productLabels, type ProductType } from '../productTypes';

export function ProductTypeSelect({ value, onChange, all, disabled }: {
  value: string; onChange: (value: ProductType | '') => void; all?: boolean; disabled?: boolean;
}) {
  return <label className="field">
    <span className="label">Тип товара</span>
    <select className="input" value={value} disabled={disabled} onChange={e => onChange(e.target.value as ProductType | '')}>
      {all && <option value="">Все товары</option>}
      {Object.entries(productLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
  </label>;
}
