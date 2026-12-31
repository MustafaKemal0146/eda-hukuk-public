// Dilekçe dışa aktarımı: editör JSON'u -> düz bloklar -> Word (DOCX); editör JSON'u -> DocAST -> UYAP
// (UDF, Python belge motoru; bkz. udf/python-engine.ts). Yazıcı kurumsal webdekiyle aynıdır
// (`@eda/editor/office`); dosya adı Türkçe karakterleri korur (RFC 5987) ve eski istemciler için ASCII yedek taşır.
import { toDocAst } from '@eda/editor/docast';
import { buildDocxBytes, docToBlocks } from '@eda/editor/office';
import { docLayoutOf } from '@eda/editor/schema';
import { checkDoc, type DocumentRecord } from './documents.ts';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const ASCII: Readonly<Record<string, string>> = {
  ç: 'c',
  Ç: 'C',
  ğ: 'g',
  Ğ: 'G',
  ı: 'i',
  İ: 'I',
  ö: 'o',
  Ö: 'O',
  ş: 's',
  Ş: 'S',
  ü: 'u',
  Ü: 'U',
};

/** Dosya adı gövdesi: yol/ayraç ve denetim karakterleri atılır, 120 karakter. */
export function fileStem(title: string): string {
  const stem = title
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return stem === '' ? 'dilekce' : stem;
}

export function contentDisposition(title: string, ext: string): string {
  const stem = fileStem(title);
  const ascii = stem
    .replace(/[çÇğĞıİöÖşŞüÜ]/g, (ch) => ASCII[ch] ?? ch)
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}.${ext}"; filename*=UTF-8''${encodeURIComponent(`${stem}.${ext}`)}`;
}

type DocAttrsJson = { attrs?: Record<string, unknown> };

export function docxOf(record: DocumentRecord): Uint8Array {
  const json = record.doc as DocAttrsJson & Parameters<typeof docToBlocks>[0];
  return buildDocxBytes(record.title, docToBlocks(json), docLayoutOf(json.attrs ?? {}));
}

export const UDF_MIME = 'application/octet-stream';

/**
 * Belge motorunun dışa aktarım isteği (`@eda/contracts` ExportRequest). DocAST kurumsal editörün aynı
 * dönüştürücüsüyle (`toDocAst`) üretilir; e-imza ibaresi gibi yasaklı ifade varsa `DocAstError` atar.
 */
export function udfRequestOf(record: DocumentRecord, jobId: string): string {
  const docAst = toDocAst(checkDoc(record.doc), {
    kind: 'petition',
    title: record.title,
    citations: new Map(),
    letterhead: null,
    includeLetterhead: false,
  });
  return JSON.stringify({
    jobId,
    format: 'udf',
    docAst,
    options: { pageNumbers: true, fixedTimestamp: null },
  });
}
