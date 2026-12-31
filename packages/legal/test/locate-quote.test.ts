// Alıntının karar metnindeki paragrafı (okuyucuda vurgulama): sonuç `matchQuote` ile hep aynı yönde.
import { describe, expect, it } from 'vitest';
import { locateQuote, matchQuote } from '../src/kunye/quote.ts';

const OPTS = { fragmentMinChars: 12 };
const PARAS = [
  'T.C. YARGITAY 3. HUKUK DAİRESİ',
  'Tahliye taahhüdünün geçerli olabilmesi için kiralananın tesliminden sonra verilmesi gerekir.',
  'Taahhütnamenin tarihi boş bırakılmışsa, boşluğun sonradan doldurulduğu iddiası ispatlanmalıdır.',
  'Sonuç olarak hüküm onanmıştır.',
];

describe('locateQuote', () => {
  it('alıntının geçtiği paragrafı bulur (büyük/küçük harf ve noktalama farkına dayanıklı)', () => {
    const r = locateQuote('kiralananın TESLİMİNDEN sonra verilmesi gerekir', PARAS, OPTS);
    expect(r).toEqual({ status: 'matched', paragraphs: [1] });
  });

  it('kısaltmalı alıntı parçaları sırayla aranır, iki paragrafa yayılabilir', () => {
    const r = locateQuote(
      'tesliminden sonra verilmesi gerekir […] boşluğun sonradan doldurulduğu iddiası',
      PARAS,
      OPTS,
    );
    expect(r).toEqual({ status: 'matched', paragraphs: [1, 2] });
  });

  it('paragraf sınırını aşan tek parça iki paragrafı da işaretler', () => {
    const r = locateQuote('verilmesi gerekir. Taahhütnamenin tarihi boş', PARAS, OPTS);
    expect(r).toEqual({ status: 'matched', paragraphs: [1, 2] });
  });

  it('metinde olmayan alıntı ve çok kısa alıntı', () => {
    expect(locateQuote('tahliye taahhüdü her durumda geçersizdir', PARAS, OPTS)).toEqual({
      status: 'mismatch',
    });
    expect(locateQuote('kısa', PARAS, OPTS)).toEqual({ status: 'too_short' });
    expect(locateQuote('tesliminden sonra verilmesi', [], OPTS)).toEqual({ status: 'mismatch' });
  });

  it('denetimle aynı sonuç: eşleşme durumu matchQuote ile birebir', () => {
    const quotes = [
      'kiralananın tesliminden sonra verilmesi gerekir',
      'sonradan doldurulduğu iddiası ispatlanmalıdır … hüküm onanmıştır',
      'hüküm onanmıştır … tesliminden sonra verilmesi',
      'bu cümle kararda geçmiyor hiç ama uzun',
      'kısa',
    ];
    for (const q of quotes) {
      expect(locateQuote(q, PARAS, OPTS).status).toBe(matchQuote(q, PARAS, OPTS).status);
    }
  });
});
