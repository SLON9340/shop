/**
 * «Умный» поиск по каталогу без внешних сервисов:
 * - кириллица и латиница сравниваются в одном виде (фифа = FIFA, хало = Halo);
 * - сокращения по первым буквам (гта → Grand Theft Auto);
 * - опечатки (spidr man → Spider-Man), слитное и раздельное написание;
 * - запрос в неправильной раскладке (Ьфкшщ → Mario) — если по исходному ничего не нашлось;
 * - ключевые слова товара (сленг, русские названия), жанр и платформа.
 */

const RU_LAT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

const EN_KEYS = "qwertyuiop[]asdfghjkl;'zxcvbnm,.`";
const RU_KEYS = 'йцукенгшщзхъфывапролджэячсмитьбюё';

function swapLayout(s: string, from: string, to: string): string {
  return [...s.toLowerCase()].map((ch) => {
    const i = from.indexOf(ch);
    return i >= 0 ? to[i]! : ch;
  }).join('');
}

/** Запрос, набранный в другой раскладке клавиатуры. */
export function layoutVariants(q: string): string[] {
  const out = new Set<string>();
  if (/[a-z[\];',.`]/i.test(q)) out.add(swapLayout(q, EN_KEYS, RU_KEYS));
  if (/[а-яё]/i.test(q)) out.add(swapLayout(q, RU_KEYS, EN_KEYS));
  out.delete(q.toLowerCase());
  return [...out];
}

export function normalizeWords(s: string): string {
  return s.toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Приводит слово к «фонетическому» латинскому виду, общему для русского и английского написания. */
export function phonetic(word: string): string {
  let s = [...word].map((ch) => RU_LAT[ch] ?? ch).join('');
  s = s
    .replace(/sch/g, 'ʃ')
    .replace(/ch/g, 'ç')
    .replace(/ph/g, 'f')
    .replace(/th/g, 't')
    .replace(/ck/g, 'k')
    .replace(/kh/g, 'h')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/q/g, 'k')
    .replace(/w/g, 'v')
    .replace(/x/g, 'ks')
    .replace(/j/g, 'dzh')
    .replace(/ç/g, 'ch')
    .replace(/ʃ/g, 'sch')
    .replace(/(.)\1+/g, '$1');
  return s;
}

const QUERY_STOP_WORDS = new Set(['игра', 'игры', 'игру', 'для', 'на', 'и', 'the', 'диск', 'диски', 'картридж']);

export interface SearchIndex {
  tokens: string[];
  joined: string;
  acronym: string;
}

export function buildIndex(parts: string[]): SearchIndex {
  const words = normalizeWords(parts.join(' ')).split(' ').filter(Boolean).map(phonetic).filter(Boolean);
  const tokens = [...words];
  // Пары соседних слов слитно: «spider man» ↔ «spiderman».
  for (let i = 0; i + 1 < words.length; i++) tokens.push(words[i]! + words[i + 1]!);
  // Аббревиатура по первым буквам/числам названия (первая часть — до ключевых слов).
  const titleWords = normalizeWords(parts[0] ?? '').split(' ').filter(Boolean);
  const acronym = titleWords.map((w) => (/^\d+$/.test(w) ? w : phonetic(w)[0] ?? '')).join('');
  return { tokens, joined: words.join(''), acronym };
}

/** Расстояние Дамерау–Левенштейна (с перестановкой соседних букв), с ранним выходом. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2 = new Array<number>(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur[j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    for (let j = 0; j <= b.length; j++) prev2[j] = prev[j]!;
    prev = cur;
  }
  return prev[b.length]!;
}

/** Согласные слова: «spaydermen» и «spiderman» → «spdrmn». */
function skeleton(w: string): string {
  return w.replace(/[aeiouy]/g, '');
}

function tokenScore(qt: string, idx: SearchIndex): number {
  let best = 0;
  const allowed = qt.length >= 8 ? 2 : qt.length >= 4 ? 1 : 0;
  const qs = qt.length >= 5 ? skeleton(qt) : '';
  for (const t of idx.tokens) {
    if (t === qt) return 4;
    if (t.startsWith(qt) && (qt.length >= 2 || /\d/.test(qt))) best = Math.max(best, 3);
    else if (best < 1 && allowed && (qt.length >= 6 || t[0] === qt[0])) {
      // Опечатки: в коротких словах первая буква должна совпадать — иначе слишком много ложных совпадений.
      if (editDistance(qt, t, allowed) <= allowed || (t.length > qt.length && editDistance(qt, t.slice(0, qt.length), allowed) <= allowed)) best = 1;
    }
    if (best < 1 && qs.length >= 4 && skeleton(t) === qs) best = 1;
  }
  if (best < 2 && (qt.length >= 3 || /^\d+$/.test(qt)) && idx.joined.includes(qt)) best = 2;
  if (best < 2 && qt.length >= 2 && qt.length <= 6 && idx.acronym.length >= 2 && idx.acronym.startsWith(qt)) best = 2;
  return best;
}

export function queryTokens(q: string): string[] {
  const words = normalizeWords(q).split(' ').filter(Boolean);
  const meaningful = words.filter((w) => !QUERY_STOP_WORDS.has(w));
  return (meaningful.length ? meaningful : words).map(phonetic).filter(Boolean);
}

/** 0 — не подходит; иначе чем больше, тем точнее совпадение. Все слова запроса должны найтись. */
export function matchScore(tokens: string[], idx: SearchIndex): number {
  if (tokens.length === 0) return 0;
  let sum = 0;
  for (const qt of tokens) {
    const s = tokenScore(qt, idx);
    if (s === 0) return 0;
    sum += s;
  }
  return sum;
}

/** Отбирает и ранжирует элементы. Если ничего не нашлось — пробует запрос в другой раскладке. */
export function smartSearch<T>(items: T[], q: string, parts: (item: T) => string[]): { item: T; score: number }[] {
  const indexes = items.map((item) => ({ item, idx: buildIndex(parts(item)) }));
  const run = (query: string) =>
    indexes
      .map(({ item, idx }) => ({ item, score: matchScore(queryTokens(query), idx) }))
      .filter((r) => r.score > 0);
  let res = run(q);
  if (res.length === 0) {
    for (const v of layoutVariants(q)) {
      res = run(v);
      if (res.length) break;
    }
  }
  return res;
}
