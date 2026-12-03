/** Horizontal game spines. OCR may return the logo and vertical product code as independent text blocks. */
interface Word { text: string; boundingBox: { vertices: { x: number; y: number }[] } }
interface Box { text: string; left: number; right: number; center: number; height: number }
interface Row { center: number; height: number; words: Box[] }

// Verified from the original packaging. The five digits after the prefix identify the release;
// OCR sometimes appends a second, vertically printed manufacturing number.
const releases: Record<string, string> = {
  CUSA10213: 'Horizon Zero Dawn Complete Edition',
  CUSA16746: 'It Takes Two',
  PPSA03671: 'MARVEL Росомаха',
  CUSA11407: 'Metro Exodus',
  PPSA01528: 'Overcooked! All You Can Eat',
  CUSA00851: 'Call of Duty: Advanced Warfare',
  PPSA38650: 'The Walking Dead: Streets of Survival Deluxe Edition',
  CUSA13010: 'The Long Dark',
};
const serial = /\b(CUSA|PPSA|B[CL](?:[AEKU]S|J[MS]))[\s-]*(\d{5})\d*/i;

export function spineSerialAlias(raw: string) {
  const matches = [...raw.matchAll(new RegExp(serial, 'gi'))];
  if (matches.length !== 1) return null;
  const [, prefix, number] = matches[0]!;
  return '@spine:' + prefix!.toUpperCase() + number;
}
const logo = /^(?:PS\s*[345]|PlayStation\s*[345]|Nintendo\s+Switch(?:\s+2)?|P\.?[JS]\.?[A4S5])[.®™]*$/i;

// A misread digit must not silently replace a different game's title.
export function corroboratesTitle(title: string, known: string) {
  const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
    .replace(/[асеорху]/g, c => 'aceopxy'['асеорху'.indexOf(c)]!);
  const observed = normalize(title);
  const canonical = normalize(known);
  const size = Math.min(4, canonical.length);
  if (!size) return false;
  for (let i = 0; i + size <= canonical.length; i++) {
    if (observed.includes(canonical.slice(i, i + size))) return true;
  }
  return false;
}

function box(word: Word): Box {
  const xs = word.boundingBox.vertices.map(v => v.x);
  const ys = word.boundingBox.vertices.map(v => v.y);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  return { text: word.text.trim(), left: Math.min(...xs), right: Math.max(...xs),
    center: (bottom + top) / 2, height: Math.max(1, bottom - top) };
}

function nearest(rows: Row[], word: Box) {
  let best: Row | undefined;
  let distance = Infinity;
  for (const row of rows) {
    const gap = Math.abs(row.center - word.center);
    if (gap < distance && gap <= Math.max(row.height, word.height) * 0.9) {
      best = row;
      distance = gap;
    }
  }
  return best;
}

// A subtitle often sits directly below the main text. Keep a separate edition
// label to the right in reading order after both lines.
function titleWords(words: Box[]) {
  const columns: Box[][] = [];
  let right = -Infinity;
  for (const word of words) {
    if (!columns.length || word.left - right > word.height * 1.5) columns.push([]);
    columns.at(-1)!.push(word);
    right = Math.max(right, word.right);
  }
  return columns.flatMap(column => {
    const layered = column.some((a, i) => column.slice(i + 1).some(b =>
      b.left < a.right && Math.abs(a.center - b.center) > Math.min(a.height, b.height) * 0.65));
    if (!layered) return column;
    const bands: Box[][] = [];
    for (const word of [...column].sort((a, b) => a.center - b.center)) {
      const first = bands.at(-1)?.[0];
      if (!first || word.center - first.center > Math.min(first.height, word.height) * 0.65) bands.push([]);
      bands.at(-1)!.push(word);
    }
    return bands.flatMap(band => band.sort((a, b) => a.left - b.left));
  });
}

export function spineLines(ocr: Word[], width?: number) {
  const words = ocr.map(box).filter(w => w.text);
  const rightEdge = width || Math.max(1, ...words.map(w => w.right));
  const labels: Box[] = [];
  const titles: Box[] = [];
  for (const w of words) {
    const atEnd = w.left > rightEdge * 0.73;
    if (logo.test(w.text) || /^(CUSA|PPSA|B[CL](?:[AEKU]S|J[MS]))(?:[\s-]*\d+)?$/i.test(w.text) ||
        (atEnd && (/^\d{4,}$/.test(w.text) || /^(?:deep|silver|ea|ss|atlus|playstation)$/i.test(w.text) ||
          w.height > (w.right - w.left) * 2))) labels.push(w);
    else if (/[\p{L}\p{N}]/u.test(w.text)) titles.push(w);
  }

  // Larger title words establish a baseline before small superscripts or subtitles arrive.
  const rows: Row[] = [];
  for (const w of titles.sort((a, b) => b.height - a.height || a.left - b.left)) {
    const row = nearest(rows, w);
    if (row) row.words.push(w);
    else rows.push({ center: w.center, height: w.height, words: [w] });
  }
  for (const label of labels) nearest(rows, label)?.words.push(label);

  return rows.sort((a, b) => a.center - b.center).flatMap(row => {
    const ordered = row.words.sort((a, b) => a.left - b.left);
    const raw = ordered.map(w => w.text).join(' ');
    const title = titleWords(ordered.filter(w => !labels.includes(w))).map(w => w.text)
      .join(' ').replace(/[™®]/g, '').trim();
    if (!/\p{L}/u.test(title)) return [];
    // Read split serials in OCR order too: rotated words can have the same x coordinate.
    const codes = ordered.map(w => serial.exec(w.text)).filter(m => m !== null);
    const prefix = ordered.find(w => /^(CUSA|PPSA|B[CL](?:[AEKU]S|J[MS]))$/i.test(w.text));
    if (prefix) {
      const number = ordered.filter(w => /^\d{5}$/.test(w.text) && Math.abs(w.left - prefix.left) < row.height * 2);
      if (number.length === 1) codes.push(serial.exec(prefix.text + number[0]!.text)!);
    }
    const match = codes.length === 1 ? codes[0] : undefined;
    const generation = match ? (match[1]!.toUpperCase() === 'CUSA' ? 'PS4' : match[1]!.toUpperCase() === 'PPSA' ? 'PS5' : 'PS3')
      : ordered.find(w => /^(?:PS\s*[345]|PlayStation\s*[345]|Nintendo\s+Switch(?:\s+2)?)[.®™]*$/i.test(w.text))?.text;
    const known = match && releases[match[1]!.toUpperCase() + match[2]];
    const display = known && corroboratesTitle(title, known) ? known : title;
    return [{ text: [generation, display].filter(Boolean).join(' '),
      rawText: raw, center: row.center, height: row.height, hasPlatform: Boolean(generation) }];
  });
}
