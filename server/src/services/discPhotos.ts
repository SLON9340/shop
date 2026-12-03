import { detectPlatform, type ParsedInvoice } from './invoicePdf.js';

export type PhotoMode = 'invoice' | 'cover' | 'stack';
interface DiscLine { text: string; rawText?: string; height: number }

const platformLabel = /\b(?:PlayStation\s*[345]|PS\s*[345]|Nintendo\s+Switch(?:\s+2)?)\b/gi;
const packaging = /^(?:полностью|на русском|русск(?:ие|ая)|для детей|для лиц|playstation studios|blu-ray|pegi|usk|www\.|официальн|лицензионн|языке$|studios$|sumo$|digital$)/iu;

/** На обложке собираем крупные строки названия, у стопки одна строка соответствует корешку. */
export function appendDiscPhoto(parsed: ParsedInvoice, lines: DiscLine[], mode: 'cover' | 'stack', page: number) {
  const candidates = lines.map(line => ({
    ...line, title: line.text.replace(platformLabel, '').replace(/^[\s|:–-]+|[\s|:–-]+$/g, '').trim(),
  })).filter(line => /\p{L}/u.test(line.title) && !packaging.test(line.title));
  if (!candidates.length) {
    parsed.warnings.push(`Фото ${page}: название не прочитано. Добавьте диск вручную.`);
    return;
  }
  const maxHeight = Math.max(...candidates.map(line => line.height));
  const groups = mode === 'stack' ? candidates.map(line => [line])
    : [candidates.filter(line => line.height >= maxHeight * 0.45)];
  const platformLine = [...lines].filter(line => detectPlatform(line.text).platform).sort((a, b) => b.height - a.height)[0];
  for (const group of groups) {
    const title = group.map(line => line.title).join(' ').slice(0, 200);
    const raw = group.map(line => line.rawText ?? line.text).join(' ');
    const platform = detectPlatform(mode === 'cover' ? platformLine?.text ?? '' : group[0]!.text);
    parsed.items.push({
      position: parsed.items.length + 1, title, rawText: `Фото ${page}: ${raw}`.slice(0, 1000), quantity: 1,
      unitCostKopecks: 0, vatIncluded: false, condition: 'new', ...platform,
    });
  }
}
