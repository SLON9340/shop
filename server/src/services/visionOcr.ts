import { spineLines } from './discSpines.js';
import { readSwitchBadges } from './switchBadge.js';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { groupLines, type PdfLine } from './invoicePdf.js';

export type VisionConfig = Pick<AppConfig, 'visionApiKey' | 'visionFolderId'>;
export type VisionFormat = 'JPEG' | 'PNG' | 'PDF';

const index = z.coerce.number().int().nonnegative().default(0);
const vertex = z.object({ x: index, y: index });
const word = z.object({ text: z.string(), boundingBox: z.object({ vertices: z.array(vertex).min(2) }) });
const annotation = z.object({
  width: index.optional(),
  height: index.optional(),
  tables: z.array(z.object({
    cells: z.array(z.object({ rowIndex: index, columnIndex: index, text: z.string().default('') })),
  })).default([]),
  blocks: z.array(z.object({ lines: z.array(z.object({ words: z.array(word).default([]) })).default([]) })).default([]),
});
const responseSchema = z.union([
  z.object({ result: z.object({ textAnnotation: annotation }) }).transform(v => v.result.textAnnotation),
  z.object({ textAnnotation: annotation }).transform(v => v.textAnnotation),
]);

export function requireVision(config: VisionConfig) {
  if (!config.visionApiKey || !config.visionFolderId) {
    throw new HttpError(503, 'OCR_DISABLED', 'Распознавание фото не настроено. Загрузите PDF с текстом или внесите позиции вручную.');
  }
}

/** Ячейки таблицы уже упорядочены индексами. Вне табличного режима собираем слова по координатам. */
function invoiceLines(data: z.infer<typeof annotation>): PdfLine[] {
  const lines: PdfLine[] = [];
  for (const table of data.tables) {
    const rows = new Map<number, PdfLine['cells']>();
    for (const cell of table.cells) {
      const text = cell.text.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const cells = rows.get(cell.rowIndex) ?? [];
      const x = cell.columnIndex * 50;
      cells.push({ x, x2: x + 49, text });
      rows.set(cell.rowIndex, cells);
    }
    for (const [, cells] of [...rows].sort(([a], [b]) => a - b)) {
      lines.push({ y: -lines.length * 12, h: 8, cells: cells.sort((a, b) => a.x - b.x) });
    }
  }
  const fragments = data.blocks.flatMap(block => block.lines.flatMap(line => line.words.map(w => {
    const xs = w.boundingBox.vertices.map(v => v.x);
    const ys = w.boundingBox.vertices.map(v => v.y);
    return { s: w.text, x: Math.min(...xs), y: -Math.max(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(1, Math.max(...ys) - Math.min(...ys)) };
  })));
  const textLines = groupLines(fragments);
  if (!lines.length) return textLines;
  // Реквизиты и итог часто напечатаны вне таблицы. Строки товаров берём ровно один раз.
  const metadata = textLines.filter(line => /^(?:продавец|поставщик|грузоотправитель|итого|всего|к оплате|накладная|сч[её]т|упд)/i.test(line.cells.map(c => c.text).join(' ')));
  return [...lines, ...metadata];
}

async function recognize(config: VisionConfig, bytes: Uint8Array, format: VisionFormat, page: number, model: string) {
  requireVision(config);
  try {
    const res = await fetch('https://ai.api.cloud.yandex.net/ocr/v1/recognizeText', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Api-Key ' + config.visionApiKey, 'x-folder-id': config.visionFolderId! },
      body: JSON.stringify({ mimeType: format === 'PDF' ? 'application/pdf' : format, languageCodes: ['ru', 'en'], model, content: Buffer.from(bytes).toString('base64') }),
      signal: AbortSignal.timeout(45_000),
    });
    if (res.status === 401 || res.status === 403) throw new HttpError(502, 'OCR_AUTH', 'Yandex Vision отклонил доступ. Проверьте API-ключ, каталог и роль сервисного аккаунта.');
    if (res.status === 429) throw new HttpError(503, 'OCR_RATE_LIMIT', 'Достигнут лимит запросов Yandex Vision. Повторите загрузку позже.');
    if (!res.ok) throw new Error('Vision HTTP error');
    return responseSchema.parse(await res.json());
  } catch (e) {
    if (e instanceof HttpError) throw e;
    // Не включаем ответ провайдера, тело запроса и заголовки в ошибки приложения.
    throw new HttpError(502, 'OCR_FAILED', `Не удалось распознать страницу ${page} через Yandex Vision OCR. Проверьте настройки и повторите загрузку.`);
  }
}

export async function recognizePage(config: VisionConfig, bytes: Uint8Array, format: VisionFormat, page: number): Promise<PdfLine[]> {
  const data = await recognize(config, bytes, format, page, 'table');
  return invoiceLines(data).map(line => ({ ...line, ocrPage: page }));
}

export async function recognizeDiscLines(config: VisionConfig, bytes: Uint8Array, format: VisionFormat, page: number, stack: boolean) {
  const data = await recognize(config, bytes, format, page, 'page');
  if (stack) {
    const lines = spineLines(data.blocks.flatMap(block => block.lines.flatMap(line => line.words)), data.width);
    if (data.width && data.height && lines.some(l => !l.hasPlatform)) {
      const badge = await readSwitchBadges(bytes, data.width, data.height).catch(() => undefined);
      for (const line of lines) {
        if (!line.hasPlatform && badge?.(line.center, line.height)) {
          line.text = 'Nintendo Switch 2 ' + line.text;
          line.rawText += ' [логотип Nintendo Switch 2]';
        }
      }
    }
    return lines;
  }
  return data.blocks.flatMap(block => block.lines.filter(line => line.words.length).map(line => {
    const heights = line.words.map(w => {
      const ys = w.boundingBox.vertices.map(v => v.y);
      return Math.max(...ys) - Math.min(...ys);
    }).sort((a, b) => a - b);
    return { text: line.words.map(w => w.text).join(' '), height: heights[Math.floor(heights.length / 2)]! };
  }));
}
