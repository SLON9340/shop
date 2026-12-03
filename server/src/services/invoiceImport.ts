import { PDFDocument } from 'pdf-lib';
import { HttpError } from '../errors.js';
import { extractPdfLines, MAX_PDF_PAGES, parseInvoice, type PdfLine } from './invoicePdf.js';
import { appendDiscPhoto, type PhotoMode } from './discPhotos.js';
import { recognizeDiscLines, recognizePage, requireVision, type VisionConfig, type VisionFormat } from './visionOcr.js';

export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;
export const MAX_RECEIPT_FILES = 10;
export const MAX_BATCH_BYTES = 30 * 1024 * 1024;
export interface InvoiceFile { bytes: Buffer; filename: string | null }

export function fileFormat(bytes: Buffer): VisionFormat {
  if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') return 'PDF';
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'JPEG';
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'PNG';
  throw new HttpError(415, 'INVOICE_FORMAT', 'Загрузите PDF или фотографии JPEG/PNG.');
}

export function checkBatch(files: InvoiceFile[]) {
  if (!files.length) throw new HttpError(400, 'NO_FILE', 'Файл не передан');
  if (files.length > MAX_RECEIPT_FILES || files.reduce((s, f) => s + f.bytes.length, 0) > MAX_BATCH_BYTES) {
    throw new HttpError(413, 'BATCH_LIMIT', 'Принимается до 10 файлов общим размером до 30 МБ.');
  }
  for (const f of files) {
    if (f.bytes.length > MAX_RECEIPT_BYTES) throw new HttpError(413, 'FILE_TOO_LARGE', 'Файл больше 10 МБ.');
    if (fileFormat(f.bytes) === 'PDF' && files.length !== 1) {
      throw new HttpError(400, 'MIXED_INPUT', 'Выберите один PDF или несколько фотографий одной накладной.');
    }
  }
}

function finish(pages: PdfLine[][], ocrPages: number[]) {
  const parsed = parseInvoice(pages);
  if (ocrPages.length) {
    if (!parsed.hasText) parsed.warnings = [];
    parsed.warnings.unshift('Сверьте с оригиналом названия, количество и закупочные цены. Страницы OCR: ' + ocrPages.join(', ') + '.');
    for (const n of ocrPages) {
      if (!parseInvoice([pages[n - 1]!]).items.length) parsed.warnings.push(`Стр. ${n}: товарные позиции не распознаны. Проверьте оригинал и добавьте их вручную.`);
    }
  }
  return parsed;
}

async function parsePdf(bytes: Buffer, config: VisionConfig) {
  const enabled = Boolean(config.visionApiKey && config.visionFolderId);
  let extracted: Awaited<ReturnType<typeof extractPdfLines>>;
  try {
    extracted = await extractPdfLines(new Uint8Array(bytes), enabled);
  } catch {
    throw new HttpError(422, 'PDF_UNREADABLE', 'Не удалось прочитать PDF. Проверьте, что файл не повреждён и не защищён паролем.');
  }
  const { pages, pageCount, scanPages } = extracted;
  let original: PDFDocument | undefined;
  for (const n of scanPages) {
    let single: Uint8Array = bytes;
    if (pageCount > 1) {
      try {
        original ??= await PDFDocument.load(bytes);
        const part = await PDFDocument.create();
        const [copied] = await part.copyPages(original, [n - 1]);
        part.addPage(copied!);
        single = await part.save();
      } catch {
        throw new HttpError(422, 'PDF_PAGE', `Не удалось извлечь страницу ${n} из PDF.`);
      }
    }
    const recognized = await recognizePage(config, single, 'PDF', n);
    if (recognized.length) pages[n - 1] = recognized;
  }
  const parsed = finish(pages, [...scanPages]);
  if (pageCount > MAX_PDF_PAGES) parsed.warnings.push(`Обработаны только первые ${MAX_PDF_PAGES} страниц из ${pageCount}.`);
  return parsed;
}

export async function readInvoice(files: InvoiceFile[], config: VisionConfig, mode: PhotoMode = 'invoice') {
  const first = files[0]!;
  if (fileFormat(first.bytes) === 'PDF') {
    if (mode !== 'invoice') throw new HttpError(415, 'DISC_FORMAT', 'Выберите фото дисков в JPEG или PNG.');
    return { parsed: await parsePdf(first.bytes, config), pdf: first.bytes, filename: first.filename };
  }

  requireVision(config);
  const doc = await PDFDocument.create();
  const pages: PdfLine[][] = [];
  const discs = parseInvoice([]);
  discs.warnings = ['Сверьте названия, платформу, состояние и количество дисков. Введите закупочную цену для каждой позиции.'];
  for (const [i, file] of files.entries()) {
    const format = fileFormat(file.bytes);
    const bytes = new Uint8Array(file.bytes);
    const tooLarge = () => new HttpError(413, 'PIXEL_LIMIT', `Стр. ${i + 1}: допустимо до 20 мегапикселей.`);
    try {
      if (format === 'PNG' && file.bytes.readUInt32BE(16) * file.bytes.readUInt32BE(20) > 20_000_000) throw tooLarge();
      const embedded = format === 'PNG' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      if (embedded.width * embedded.height > 20_000_000) throw tooLarge();
      const page = doc.addPage([embedded.width, embedded.height]);
      page.drawImage(embedded, { x: 0, y: 0, width: embedded.width, height: embedded.height });
      await embedded.embed();
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(422, 'IMAGE_UNREADABLE', `Стр. ${i + 1}: не удалось прочитать изображение.`);
    }
    if (mode === 'invoice') pages.push(await recognizePage(config, bytes, format, i + 1));
    else appendDiscPhoto(discs, await recognizeDiscLines(config, bytes, format, i + 1, mode === 'stack'), mode, i + 1);
  }
  if (mode !== 'invoice') return { parsed: discs, pdf: await doc.save(), filename: 'Фото дисков.pdf' };
  return { parsed: finish(pages, pages.map((_, i) => i + 1)), pdf: await doc.save(), filename: 'Накладная.pdf' };
}
