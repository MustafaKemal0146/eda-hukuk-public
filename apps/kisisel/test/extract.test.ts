// Ek metni çıkarma: tür içerikten belirlenir (ad yanıltamaz), PDF sayfa konumları, Word paragraf ve
// sekmeleri, Türkçe eski kodlamalı metin, resim OCR'a gider, bozuk/metinsiz/büyük dosya açık hata
// verir. OCR dil verisi indirmesi özet doğrulamasıyla. PDF ve DOCX test içinde üretilir (sentetik).
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import {
  decodeText,
  detectKind,
  docxXmlToText,
  ExtractError,
  extract,
  MAX_FILE_BYTES,
  type OcrPort,
} from '../src/extract/index.ts';
import { ensureTessdata, TESSDATA } from '../src/extract/ocr.ts';

const noOcr: OcrPort = {
  recognize: async () => {
    throw new Error('OCR çağrılmamalı');
  },
};

/** En küçük geçerli PDF: her sayfada tek satır Helvetica metin, doğru xref konumları. */
export function makePdf(pages: readonly string[]): Uint8Array {
  const objs: string[] = [];
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ');
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  pages.forEach((text, i) => {
    const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
    );
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return strToU8(out);
}

export function makeDocx(bodyXml: string): Uint8Array {
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`;
  return zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8(doc),
  });
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('tür belirleme', () => {
  it('içerikten: ad yanıltamaz', () => {
    expect(detectKind(makePdf(['a']), 'resim.png')).toBe('pdf');
    expect(
      detectKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'x.pdf'),
    ).toBe('png');
    expect(detectKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'x')).toBe('jpeg');
    expect(detectKind(strToU8('merhaba'), 'not.txt')).toBe('txt');
    expect(detectKind(strToU8('merhaba'), 'betik.exe')).toBeNull();
    expect(detectKind(new Uint8Array([0x61, 0x00, 0x62]), 'ikili.txt')).toBeNull();
  });
});

describe('çıkarma', () => {
  it('PDF: sayfa sayısı ve sayfa başlangıç konumları', async () => {
    const x = await extract(makePdf(['Kira sozlesmesi', 'Tahliye taahhudu']), 'a.pdf', noOcr);
    expect(x.fileType).toBe('pdf');
    expect(x.pageCount).toBe(2);
    expect(x.text).toContain('Kira sozlesmesi');
    expect(x.text.slice(x.pageOffsets[1])).toMatch(/^Tahliye taahhudu/);
    expect(x.ocr).toBe(false);
  });

  it('PDF: metin katmanı yoksa açık hata; bozuk PDF bozuk', async () => {
    await expect(extract(makePdf(['']), 'tarama.pdf', noOcr)).rejects.toMatchObject({
      reason: 'metin_yok',
    });
    await expect(extract(strToU8('%PDF-1.4\nçöp'), 'b.pdf', noOcr)).rejects.toMatchObject({
      reason: 'bozuk',
    });
  });

  it('Word: paragraf, sekme, satır sonu ve XML varlıkları', async () => {
    const body =
      '<w:p><w:r><w:t>Davacı</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve"> Ahmet &amp; Ortakları</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Talep: 10.000 TL</w:t><w:br/><w:t>&#350;art &#x130;</w:t></w:r></w:p>';
    const x = await extract(makeDocx(body), 'dilekce.docx', noOcr);
    expect(x.fileType).toBe('docx');
    expect(x.text).toBe('Davacı\t Ahmet & Ortakları\nTalep: 10.000 TL\nŞart İ');
  });

  it('ZIP ama Word değil: tür hatası; bozuk ZIP: bozuk', async () => {
    await expect(
      extract(zipSync({ 'a.txt': strToU8('x') }), 'arsiv.docx', noOcr),
    ).rejects.toMatchObject({ reason: 'tur' });
    await expect(
      extract(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), 'x.docx', noOcr),
    ).rejects.toMatchObject({ reason: 'bozuk' });
  });

  it('metin: UTF-8, BOM, eski Türkçe Windows-1254 kodlaması', async () => {
    expect((await extract(strToU8('\uFEFFKira artışı\r\n'), 'n.txt', noOcr)).text).toBe(
      'Kira artışı',
    );
    // "Şirket" Windows-1254: Ş = 0xDE
    expect(decodeText(new Uint8Array([0xde, 0x69, 0x72, 0x6b, 0x65, 0x74]))).toBe('Şirket');
  });

  it('resim OCR modülüne gider; boş OCR sonucu metin yok', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    const x = await extract(png, 'foto.png', { recognize: async () => 'Tahliye  \n taahhüdü ' });
    expect(x).toMatchObject({ fileType: 'png', ocr: true, text: 'Tahliye\n taahhüdü' });
    await expect(extract(png, 'bos.png', { recognize: async () => ' \n ' })).rejects.toMatchObject({
      reason: 'metin_yok',
    });
  });

  it('desteklenmeyen tür ve boyut sınırı', async () => {
    await expect(extract(strToU8('MZ...'), 'x.exe', noOcr)).rejects.toBeInstanceOf(ExtractError);
    const big = new Uint8Array(MAX_FILE_BYTES + 1);
    await expect(extract(big, 'b.txt', noOcr)).rejects.toMatchObject({ reason: 'buyuk' });
  });

  it('docxXmlToText ardışık boş paragrafları sıkıştırır', () => {
    expect(docxXmlToText('<w:p></w:p><w:p></w:p><w:p></w:p><w:p><w:t>a</w:t></w:p>')).toBe('a');
  });
});

describe('OCR dil verisi', () => {
  const fixture = readFileSync(join(import.meta.dirname, 'fixtures', 'ocr-ornek.png'));

  it('özet tutmayan indirme kullanılmaz; ağ hatası açık hata verir', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eda-tess-'));
    dirs.push(dir);
    const wrong = async () => new Response(fixture);
    await expect(ensureTessdata(dir, wrong)).rejects.toMatchObject({ reason: 'ocr_veri' });
    const offline = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(ensureTessdata(dir, offline)).rejects.toMatchObject({ reason: 'ocr_veri' });
    expect(() => statSync(join(dir, 'tur.traineddata'))).toThrow();
  });

  it('sabitlenmiş özetler 64 onaltılık karakter', () => {
    for (const v of Object.values(TESSDATA)) expect(v.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
