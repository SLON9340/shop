/** Деньги храним и считаем в копейках (целые числа). Рубли — только для отображения. */
const rub = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 });

export function formatRub(kopecks: number): string {
  return rub.format(kopecks / 100);
}
