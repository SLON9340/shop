// 2 990 ₽, но 1 500,60 ₽ (копейки — всегда двумя цифрами).
const rub = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  trailingZeroDisplay: 'stripIfInteger',
} as Intl.NumberFormatOptions);

/** Цены хранятся в копейках; переводим в рубли только для отображения. */
export function formatRub(kopecks: number): string {
  return rub.format(kopecks / 100);
}

/** «1 234,56» → 123456 копеек. Без арифметики с плавающей точкой. null — если формат неверный. */
export function parseRubToKopecks(input: string): number | null {
  const s = input.replace(/[\s ₽]/g, '').replace(',', '.');
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

export function kopecksToInput(kopecks: number): string {
  const r = Math.floor(kopecks / 100);
  const k = kopecks % 100;
  return k ? `${r},${String(k).padStart(2, '0')}` : String(r);
}

const dt = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export function formatDate(iso: string): string {
  return dt.format(new Date(iso));
}

export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Наценка продажной цены над закупочной, например «+35%». */
export function markupLabel(saleKopecks: number, costKopecks: number | null | undefined): string | null {
  if (!costKopecks || costKopecks <= 0) return null;
  const pct = Math.round(((saleKopecks - costKopecks) / costKopecks) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

export type PriceRounding = '1' | '10' | '100' | '90';

/** Цена продажи по закупке и наценке с округлением вверх (до 10 ₽, до 100 ₽ или «…90 ₽»). */
export function priceWithMarkup(costKopecks: number, percent: number, rounding: PriceRounding): number {
  const raw = Math.ceil((costKopecks * (100 + percent)) / 100);
  const rub = Math.ceil(raw / 100);
  if (rounding === '1') return rub * 100;
  if (rounding === '10') return Math.ceil(rub / 10) * 10 * 100;
  if (rounding === '100') return Math.ceil(rub / 100) * 100 * 100;
  return (Math.ceil((rub + 10) / 100) * 100 - 10) * 100; // 4 937 → 4 990
}
