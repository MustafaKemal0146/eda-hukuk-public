// Ek metni çıkarma (Python ve ek servis yok): PDF (unpdf/pdf.js), Word .docx (fflate + XML), düz metin
// (UTF-8, yoksa Windows-1254 Türkçe) ve resim (OCR, ayrı modül). Tür dosya adından değil İÇERİKTEN
// (sihirli baytlar) belirlenir; ad yalnız metin dosyasını ayırmak için kullanılır. Özgün bayt saklanmaz.
import { unzipSync } from 'fflate';
import { getDocumentProxy, extractText as pdfText } from 'unpdf';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Çıkarılan metin üst sınırı; motor uzun eki ayrıca kırpar ve kullanıcıya bildirir. */
const MAX_TEXT_CHARS = 2_000_000;
/** DOCX içindeki belge XML'inin açılmış hâli için üst sınır (sıkıştırma bombasına karşı). */
const MAX_DOCX_XML_BYTES = 60 * 1024 * 1024;

export type FileKind = 'pdf' | 'docx' | 'txt' | 'png' | 'jpeg';

export const MIME: Record<FileKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  png: 'image/png',
  jpeg: 'image/jpeg',
};

export type ExtractReason = 'tur' | 'buyuk' | 'bozuk' | 'metin_yok' | 'ocr_veri';

/** Kullanıcıya gösterilecek, düzeltici ileti (kod ve günlük için `reason`). */
export const EXTRACT_MESSAGES: Record<ExtractReason, string> = {
  tur: 'Bu dosya türü desteklenmiyor. PDF, Word (.docx), metin (.txt) veya resim (PNG, JPEG) yükleyin.',
  buyuk: 'Dosya 25 MB sınırını aşıyor.',
  bozuk: 'Dosya açılamadı. Bozuk veya parola korumalı olabilir.',
  metin_yok:
    'Dosyada okunabilir metin bulunamadı. Taranmış bir PDF ise sayfaları resim (PNG veya JPEG) olarak yükleyin.',
  ocr_veri:
    'Resimdeki yazıyı okumak için ilk kullanımda Türkçe dil verisi indirilir (yaklaşık 9 MB). İnternet bağlantınızı kontrol edip yeniden deneyin.',
};

export class ExtractError extends Error {
  readonly reason: ExtractReason;

  constructor(reason: ExtractReason, options?: { cause?: unknown }) {
    super(EXTRACT_MESSAGES[reason], options);
    this.name = 'ExtractError';
    this.reason = reason;
  }
}

export type Extracted = {
  fileType: FileKind;
  mimeType: string;
  text: string;
  pageCount: number | null;
  /** Her sayfanın metindeki başlangıç konumu (yalnız PDF; diğerlerinde [0]). */
  pageOffsets: number[];
  ocr: boolean;
};

export interface OcrPort {
  recognize(image: Uint8Array): Promise<string>;
}

const startsWith = (b: Uint8Array, sig: readonly number[]) => sig.every((x, i) => b[i] === x);

/** İçerikten tür: PDF, ZIP içinde word/document.xml, PNG, JPEG; metin yalnız .txt/.md adıyla. */
export function detectKind(bytes: Uint8Array, name: string): FileKind | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf'; // %PDF-
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return 'docx'; // içi ayrıca doğrulanır
  if (/\.(txt|md)$/i.test(name) && !bytes.includes(0)) return 'txt';
  return null;
}

function limit(text: string): string {
  return text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text;
}

function meaningful(text: string): boolean {
  return text.replace(/\s+/g, '').length >= 3;
}

async function fromPdf(bytes: Uint8Array): Promise<Extracted> {
  let pages: string[];
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    pages = (await pdfText(pdf, { mergePages: false })).text;
  } catch (err) {
    throw new ExtractError('bozuk', { cause: err });
  }
  const offsets: number[] = [];
  let text = '';
  for (const page of pages) {
    offsets.push(text.length);
    text += `${page.trim()}\n\n`;
  }
  if (!meaningful(text)) throw new ExtractError('metin_yok');
  return {
    fileType: 'pdf',
    mimeType: MIME.pdf,
    text: limit(text.trimEnd()),
    pageCount: pages.length,
    pageOffsets: offsets,
    ocr: false,
  };
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code =
        e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

/** WordprocessingML gövdesinden düz metin: paragraf sonu, sekme ve satır sonu korunur. */
export function docxXmlToText(xml: string): string {
  const TOKEN = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>|<\/w:p>/g;
  let out = '';
  for (const m of xml.matchAll(TOKEN)) {
    const tag = m[0];
    if (m[1] !== undefined) out += decodeXml(m[1]);
    else if (tag === '<w:tab/>') out += '\t';
    else if (tag === '</w:p>') out += '\n';
    else out += '\n';
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

function fromDocx(bytes: Uint8Array): Extracted {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f) => f.name === 'word/document.xml' && f.originalSize <= MAX_DOCX_XML_BYTES,
    });
  } catch (err) {
    throw new ExtractError('bozuk', { cause: err });
  }
  const xml = files['word/document.xml'];
  // ZIP ama Word belgesi değil (veya belge XML'i sınırı aşıyor).
  if (xml === undefined) throw new ExtractError('tur');
  const text = docxXmlToText(new TextDecoder('utf-8').decode(xml));
  if (!meaningful(text)) throw new ExtractError('metin_yok');
  return {
    fileType: 'docx',
    mimeType: MIME.docx,
    text: limit(text),
    pageCount: null,
    pageOffsets: [0],
    ocr: false,
  };
}

/** UTF-8 (BOM'lu veya BOM'suz); geçersizse eski Türkçe Windows kodlaması (1254) denenir. */
export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1254').decode(bytes);
  }
}

export async function extract(bytes: Uint8Array, name: string, ocr: OcrPort): Promise<Extracted> {
  if (bytes.byteLength > MAX_FILE_BYTES) throw new ExtractError('buyuk');
  const kind = detectKind(bytes, name);
  switch (kind) {
    case 'pdf':
      return fromPdf(bytes);
    case 'docx':
      return fromDocx(bytes);
    case 'txt': {
      const text = decodeText(bytes).replace(/\r\n?/g, '\n').trim();
      if (!meaningful(text)) throw new ExtractError('metin_yok');
      return {
        fileType: 'txt',
        mimeType: MIME.txt,
        text: limit(text),
        pageCount: null,
        pageOffsets: [0],
        ocr: false,
      };
    }
    case 'png':
    case 'jpeg': {
      const text = (await ocr.recognize(bytes)).replace(/[ \t]+\n/g, '\n').trim();
      if (!meaningful(text)) throw new ExtractError('metin_yok');
      return {
        fileType: kind,
        mimeType: MIME[kind],
        text: limit(text),
        pageCount: null,
        pageOffsets: [0],
        ocr: true,
      };
    }
    default:
      throw new ExtractError('tur');
  }
}
