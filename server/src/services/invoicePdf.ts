import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Generation, Platform } from './products.js';

/**
 * Разбор PDF-накладных поставщиков (УПД, ТОРГ-12, счёт-фактура, счёт).
 * Работает локально, без внешних сервисов: из PDF берётся текстовый слой, строки таблицы
 * определяются по тройке «количество × цена = сумма». Результат — черновик, который
 * администратор обязательно проверяет перед проведением.
 */

export interface PdfCell {
  x: number;
  x2: number;
  text: string;
}

export interface PdfLine {
  /** Номер страницы оригинала при распознавании фотографии или скана. */
  ocrPage?: number;
  y: number;
  h: number;
  cells: PdfCell[];
}

export const MAX_PDF_PAGES = 30;

const require = createRequire(import.meta.url);

/** Извлекает текст PDF в виде строк с ячейками (по координатам). Страницы — по порядку. */
export async function extractPdfLines(data: Uint8Array, detectScans = false) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pkgDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const task = pdfjs.getDocument({
    data,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
    cMapUrl: pathToFileURL(path.join(pkgDir, 'cmaps') + path.sep).href,
    cMapPacked: true,
    standardFontDataUrl: pathToFileURL(path.join(pkgDir, 'standard_fonts') + path.sep).href,
  });
  try {
    const doc = await task.promise;
    const pages: PdfLine[][] = [];
    const scanPages = new Set<number>();
    const n = Math.min(doc.numPages, MAX_PDF_PAGES);
    for (let i = 1; i <= n; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const items: { s: string; x: number; y: number; w: number; h: number }[] = [];
      for (const it of tc.items) {
        if (!('str' in it) || !it.str.trim()) continue;
        const h = it.height || Math.hypot(it.transform[2] ?? 0, it.transform[3] ?? 0) || 6;
        items.push({ s: it.str, x: it.transform[4] ?? 0, y: it.transform[5] ?? 0, w: it.width, h });
      }
      const lines = groupLines(items);
      pages.push(lines);
      if (detectScans && !lines.some((line, idx) => findDataRow(line, idx))) {
        if (!lines.length) scanPages.add(i);
        else {
          // На скане иногда есть отдельный текстовый слой с номером страницы.
          const ops = await page.getOperatorList();
          if (ops.fnArray.some(op => op === pdfjs.OPS.paintImageXObject || op === pdfjs.OPS.paintInlineImageXObject)) scanPages.add(i);
        }
      }
      page.cleanup();
    }
    return { pages, pageCount: doc.numPages, scanPages };
  } finally {
    await task.destroy();
  }
}

/** Группирует фрагменты текста в строки (по y) и ячейки (по промежуткам по x). */
export function groupLines(items: { s: string; x: number; y: number; w: number; h: number }[]): PdfLine[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: { y: number; h: number; items: typeof items }[] = [];
  for (const it of sorted) {
    const line = lines.find((l) => Math.abs(l.y - it.y) < Math.min(l.h, it.h) * 0.45);
    if (line) line.items.push(it);
    else lines.push({ y: it.y, h: it.h, items: [it] });
  }
  lines.sort((a, b) => b.y - a.y);
  return lines.map((l) => {
    const its = l.items.sort((a, b) => a.x - b.x);
    const cells: PdfCell[] = [];
    for (const it of its) {
      const last = cells.at(-1);
      const gap = last ? it.x - last.x2 : Infinity;
      if (last && gap < Math.max(1.5, l.h * 0.35)) {
        last.text += (gap > l.h * 0.12 && !last.text.endsWith(' ') && !it.s.startsWith(' ') ? ' ' : '') + it.s;
        last.x2 = Math.max(last.x2, it.x + it.w);
      } else {
        cells.push({ x: it.x, x2: it.x + it.w, text: it.s });
      }
    }
    for (const c of cells) c.text = c.text.replace(/\s+/g, ' ').trim();
    return { y: l.y, h: l.h, cells: cells.filter((c) => c.text) };
  });
}

// ---------------------------------------------------------------- разбор строк

/** Число в ячейке в десятитысячных долях (чтобы не терять «1,000» и копейки). null — не число. */
export function parseNumberCell(text: string): number | null {
  const t = text.replace(/[   ]/g, ' ').trim();
  if (!/^-?(?:\d{1,3}(?: \d{3})+|\d+)(?:[.,]\d{1,4})?$/.test(t)) return null;
  const [intPart = '', frac = ''] = t.replace(/ /g, '').replace(',', '.').split('.');
  const v = Number(intPart) * 10_000 + Number(frac.padEnd(4, '0'));
  return Number.isSafeInteger(v) ? v : null;
}

const UNIT_RE = /^(шт|шт\.|штук[аи]?|ед\.?|упак\.?|уп\.?|компл\.?|pcs|796|-|—|–|х|×)$/i;
const NOISE_RE = /^(без акциза|без ндс|без налога|россия|китай|япония|не облагается|--+)$/i;
const TOTAL_RE = /(итого|всего|к оплате|сумма прописью)/i;
const HEADER_RE = /(наименование|кол-?во|количество|цена|стоимость|ед\.\s*изм|единица)/i;
const VAT_RATIOS = [1.05, 1.07, 1.1, 1.2, 1.22];

export interface ParsedItem {
  position: number;
  rawText: string;
  title: string;
  quantity: number;
  unitCostKopecks: number;
  /** Цена пересчитана с НДС (в накладной цена указана без НДС). */
  vatIncluded: boolean;
  platform: Platform | null;
  generation: Generation | null;
  condition: 'new' | 'used';
}

export interface ParsedInvoice {
  supplierName: string;
  documentNumber: string;
  documentDate: string;
  documentTotalKopecks: number | null;
  items: ParsedItem[];
  warnings: string[];
  hasText: boolean;
}

interface DataRow {
  lineIndex: number;
  line: PdfLine;
  quantity: number;
  unitCostKopecks: number;
  vatIncluded: boolean;
  titleCells: PdfCell[];
}

interface InvoiceColumns { title: number; quantity: number; price: number }

function ocrColumns(line: PdfLine): InvoiceColumns | null {
  const column = (pattern: RegExp) => line.cells.find(c => pattern.test(c.text))?.x;
  const title = column(/наименование|название товара/i);
  const quantity = column(/количество|кол[-.\s]*во/i);
  const price = column(/^цена(?:\s|,|$)|закупочная цена/i);
  return title !== undefined && quantity !== undefined && price !== undefined ? { title, quantity, price } : null;
}

/** При отсутствии подтверждённой суммы допускаем только явно подписанные колонки OCR. */
function rowFromColumns(line: PdfLine, lineIndex: number, columns: InvoiceColumns): DataRow | null {
  const cell = (x: number) => line.cells.find(c => c.x === x);
  const title = cell(columns.title);
  const q = parseNumberCell(cell(columns.quantity)?.text ?? '');
  const p = parseNumberCell(cell(columns.price)?.text ?? '');
  if (!title || !q || q % 10_000 || q < 0 || q > 100_000 * 10_000 || p === null || p <= 0) return null;
  return { lineIndex, line, quantity: q / 10_000, unitCostKopecks: Math.round(p / 100), vatIncluded: false, titleCells: [title] };
}

/** Ищет в строке тройку «количество × цена = сумма». */
function findDataRow(line: PdfLine, lineIndex: number): DataRow | null {
  const nums: { idx: number; v: number }[] = [];
  line.cells.forEach((c, idx) => {
    const v = parseNumberCell(c.text);
    if (v !== null) nums.push({ idx, v });
  });
  if (nums.length < 3) return null;
  let best: { i: number; j: number; k: number; score: number } | null = null;
  for (let i = 0; i < nums.length; i++) {
    const q = nums[i]!.v;
    if (q % 10_000 !== 0 || q <= 0 || q > 100_000 * 10_000) continue;
    const qty = q / 10_000;
    for (let j = i + 1; j < nums.length; j++) {
      const p = nums[j]!.v;
      if (p <= 0) continue;
      for (let k = j + 1; k < nums.length; k++) {
        const s = nums[k]!.v;
        // Допуск на округление цены до копеек: полкопейки на штуку + копейка.
        if (Math.abs(qty * p - s) > qty * 50 + 100) continue;
        if (qty === 1 && p !== s) continue;
        const score = k - i;
        if (!best || score < best.score || (score === best.score && i > best.i)) best = { i, j, k, score };
      }
    }
  }
  if (!best) return null;
  const qty = nums[best.i]!.v / 10_000;
  const sum = nums[best.k]!.v;
  let unit = Math.round(nums[best.j]!.v / 100);
  let vatIncluded = false;
  // Если правее есть «стоимость с НДС», считаем закупочную цену с НДС — это фактически уплаченная сумма.
  for (const n of nums.slice(best.k + 1)) {
    const ratio = n.v / sum;
    if (n.v > sum && VAT_RATIOS.some((r) => Math.abs(ratio - r) < 0.003)) {
      unit = Math.round(n.v / 100 / qty);
      vatIncluded = true;
    }
  }
  const numIdx = new Set(nums.map((n) => n.idx));
  const titleCells = line.cells.filter((c, idx) => !numIdx.has(idx) && !UNIT_RE.test(c.text) && !NOISE_RE.test(c.text) && !/%$/.test(c.text));
  return { lineIndex, line, quantity: qty, unitCostKopecks: unit, vatIncluded, titleCells };
}

export function detectPlatform(title: string): { platform: Platform | null; generation: Generation | null } {
  // Границы слов задаём явно: \b в JS не понимает кириллицу.
  const mentions = title.matchAll(/(?<![\p{L}\p{N}])(?:PS|PlayStation|ПС)[\s-]*([345])(?![\p{L}\p{N}])/giu);
  const generations = new Set(Array.from(mentions, m => ('PS' + m[1]) as Generation));
  if (generations.size) return { platform: 'playstation', generation: generations.size === 1 ? [...generations][0]! : null };
  if (/(?<![\p{L}\p{N}])((?:Nintendo\s*)?Switch[\s-]*2|NSW?2)(?![\p{L}\p{N}])/iu.test(title)) return { platform: 'switch', generation: null };
  return { platform: null, generation: null };
}

function detectCondition(title: string): 'new' | 'used' {
  return /(?<![\p{L}\p{N}])(б\/у|бу|used|уценк\p{L}*)(?![\p{L}\p{N}])/iu.test(title) ? 'used' : 'new';
}

function lineText(l: PdfLine): string {
  return l.cells.map((c) => c.text).join(' ');
}

function normalizeDate(s: string): string {
  const m = /^(\d{1,2})[./](\d{1,2})[./](\d{2,4})$/.exec(s);
  if (!m) return s;
  const y = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
  return `${y}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
}

function parseHeader(allLines: PdfLine[]) {
  let documentNumber = '';
  let documentDate = '';
  let supplierName = '';
  for (const l of allLines) {
    const t = lineText(l);
    if (!documentNumber && /(фактур|накладн|упд|счет|счёт|документ)/i.test(t)) {
      const m = /(?:№|N)\s*([A-Za-zА-Яа-яЁё0-9\-/_.]+)\s+от\s+(\d{1,2}[./]\d{1,2}[./]\d{2,4}|\d{1,2}\s+[а-яё]+\s+\d{4})/i.exec(t);
      if (m) {
        documentNumber = m[1]!;
        documentDate = normalizeDate(m[2]!);
      }
    }
    if (!supplierName) {
      const m = /^(?:Продавец|Поставщик|Грузоотправитель)\s*:?\s*(.+)$/i.exec(t);
      if (m) {
        const name = m[1]!.split(/\s*(?:,?\s*ИНН|,?\s*КПП|,\s*\d{6}|\(\d)/i)[0]!.trim();
        if (name.length >= 3) supplierName = name.slice(0, 150);
      }
    }
  }
  return { documentNumber, documentDate, supplierName };
}

/** Разбор строк PDF в позиции накладной. Чистая функция — удобно тестировать. */
export function parseInvoice(pages: PdfLine[][]): ParsedInvoice {
  const allLines = pages.flat();
  const warnings: string[] = [];
  const hasText = allLines.some((l) => l.cells.length > 0);
  const header = parseHeader(allLines);
  if (!hasText) {
    return { ...header, documentTotalKopecks: null, items: [], hasText, warnings: ['В PDF нет текстового слоя (похоже на скан). Внесите позиции вручную.'] };
  }

  const items: ParsedItem[] = [];
  let documentTotalKopecks: number | null = null;

  for (const lines of pages) {
    const rows: DataRow[] = [];
    let columns: InvoiceColumns | null = null;
    lines.forEach((line, idx) => {
      const t = lineText(line);
      if (line.ocrPage && HEADER_RE.test(t)) columns = ocrColumns(line) ?? columns;
      if (TOTAL_RE.test(t)) {
        for (const c of line.cells) {
          const v = parseNumberCell(c.text);
          if (v !== null && v % 100 === 0) documentTotalKopecks = Math.max(documentTotalKopecks ?? 0, v / 100);
        }
        return;
      }
      let row = findDataRow(line, idx);
      if (columns && line.ocrPage) {
        const labeled = rowFromColumns(line, idx, columns);
        if (labeled && (!row || row.quantity !== labeled.quantity || (!row.vatIncluded && row.unitCostKopecks !== labeled.unitCostKopecks))) {
          row = labeled;
          warnings.push(`OCR, стр. ${line.ocrPage}: сверьте количество и закупочную цену «${labeled.titleCells[0]!.text.slice(0, 100)}». Сумма строки не подтверждена.`);
        } else if (row && labeled) {
          row.titleCells = labeled.titleCells;
        }
      }
      if (row) rows.push(row);
      else if (line.ocrPage && !HEADER_RE.test(t) && line.cells.length >= 2 && /\d/.test(t) && /\p{L}/u.test(t)) {
        warnings.push(`OCR, стр. ${line.ocrPage}: проверьте строку «${t.slice(0, 100)}». Количество, цена и сумма не подтверждены.`);
      }
    });
    if (rows.length === 0) continue;

    // Колонка наименования: x самой длинной текстовой ячейки в найденных строках.
    const nameXs = rows
      .map((r) => r.titleCells.reduce<PdfCell | null>((a, c) => (!a || c.text.length > a.text.length ? c : a), null))
      .filter((c): c is PdfCell => c !== null)
      .map((c) => c.x);
    const usedLines = new Set(rows.map((r) => r.lineIndex));

    // Перенесённые строки наименования: текстовые строки без чисел рядом со строкой данных.
    const continuation = new Map<number, PdfLine[]>();
    lines.forEach((line, idx) => {
      if (usedLines.has(idx) || line.cells.length === 0) return;
      const t = lineText(line);
      if (TOTAL_RE.test(t) || HEADER_RE.test(t)) return;
      if (line.cells.some((c) => parseNumberCell(c.text) !== null)) return;
      const first = line.cells[0]!;
      const nameX = nameXs.length ? median(nameXs) : null;
      if (nameX !== null && Math.abs(first.x - nameX) > 12) return;
      let nearest: DataRow | null = null;
      let dist = Infinity;
      for (const r of rows) {
        const d = Math.abs(r.line.y - line.y);
        if (d < dist) {
          dist = d;
          nearest = r;
        }
      }
      if (!nearest || dist > nearest.line.h * 1.8) return;
      const list = continuation.get(nearest.lineIndex) ?? [];
      list.push(line);
      continuation.set(nearest.lineIndex, list);
    });

    for (const r of rows) {
      const parts: { y: number; x: number; text: string }[] = [];
      const nameX = nameXs.length ? median(nameXs) : null;
      // Ячейка наименования — в колонке наименования (иначе это, например, код товара).
      const candidates = nameX === null ? r.titleCells : r.titleCells.filter((c) => Math.abs(c.x - nameX) <= 12);
      const titleCell = candidates.reduce<PdfCell | null>((a, c) => (!a || c.text.length > a.text.length ? c : a), null);
      if (titleCell) parts.push({ y: r.line.y, x: titleCell.x, text: titleCell.text });
      for (const l of continuation.get(r.lineIndex) ?? []) parts.push({ y: l.y, x: l.cells[0]!.x, text: lineText(l) });
      parts.sort((a, b) => b.y - a.y || a.x - b.x);
      const title = parts.map((p) => p.text).join(' ').replace(/\s+/g, ' ').trim().slice(0, 150);
      const raw = [lineText(r.line), ...(continuation.get(r.lineIndex) ?? []).map(lineText)].join(' / ').slice(0, 500);
      const { platform, generation } = detectPlatform(title);
      if (r.line.ocrPage && !title) warnings.push(`OCR, стр. ${r.line.ocrPage}: проверьте название позиции ${items.length + 1}.`);
      items.push({
        position: items.length + 1,
        rawText: raw,
        title: title || `Позиция ${items.length + 1}`,
        quantity: r.quantity,
        unitCostKopecks: r.unitCostKopecks,
        vatIncluded: r.vatIncluded,
        platform,
        generation,
        condition: detectCondition(title),
      });
    }
  }

  if (items.length === 0) {
    warnings.push('Не удалось найти строки товаров (количество × цена = сумма). Внесите позиции вручную.');
  } else if (documentTotalKopecks !== null) {
    const parsed = items.reduce((s, i) => s + i.unitCostKopecks * i.quantity, 0);
    if (Math.abs(parsed - documentTotalKopecks) > items.length * 100) {
      warnings.push('Сумма распознанных позиций не совпадает с итогом накладной — проверьте, все ли строки найдены.');
    }
  }
  if (items.some((i) => i.vatIncluded)) warnings.push('Закупочные цены посчитаны с НДС (из колонки «Стоимость с НДС»).');
  return { ...header, documentTotalKopecks, items, warnings, hasText };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

export async function parseInvoicePdf(data: Uint8Array): Promise<ParsedInvoice> {
  const { pages, pageCount } = await extractPdfLines(data);
  const res = parseInvoice(pages);
  if (pageCount > MAX_PDF_PAGES) res.warnings.push(`Обработаны только первые ${MAX_PDF_PAGES} страниц из ${pageCount}.`);
  return res;
}
