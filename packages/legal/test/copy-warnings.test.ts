// Kopyalama/aktarım uyarıları: sohbetteki künye ve alıntı uyarıları metin sohbetten çıkınca kaybolmaz.
import { describe, expect, it } from 'vitest';
import {
  COPY_WARNING_LABEL,
  MISSING_SOURCE_NOTE,
  serializeForCopy,
  UNTAGGED_KUNYE_NOTE,
} from '../src/citation-tags/index.ts';

const K1 = { shortKunye: 'Y. 3. HD 2020/1234 E.', title: 'Kira tespiti' };
const K2 = { shortKunye: 'TBK m. 344', title: 'Kira bedelinin belirlenmesi' };
const sources = new Map([
  ['K1', K1],
  ['K2', K2],
]);
const TODAY = '2026-12-31';
const mark = (note: string) => `[${COPY_WARNING_LABEL}: ${note}]`;

describe('serializeForCopy uyarıları', () => {
  it('uyarı verilmezse çıktı eskisiyle aynı (kurumsal web davranışı değişmez)', () => {
    expect(serializeForCopy('Yanıt [K2].', sources, 'Kaynaklar')).toBe(
      'Yanıt (TBK m. 344).\n\nKaynaklar\n- TBK m. 344 — Kira bedelinin belirlenmesi\n',
    );
  });

  it('alıntısı tutmayan kaynak hem metinde hem kaynak listesinde işaretlenir', () => {
    const out = serializeForCopy('"Kira artışı sınırsızdır" [K1].', sources, 'Kaynaklar', {
      warnings: new Map([['K1', 'Alıntı kaynakta bulunamadı']]),
    });
    expect(out).toBe(
      `"Kira artışı sınırsızdır" (Y. 3. HD 2020/1234 E.) ${mark('Alıntı kaynakta bulunamadı')}.\n\n` +
        `Kaynaklar\n- Y. 3. HD 2020/1234 E. — Kira tespiti ${mark('Alıntı kaynakta bulunamadı')}\n`,
    );
  });

  it('çoklu etikette yalnız uyarılı kaynak notu, tekrarsız', () => {
    const out = serializeForCopy('Bkz. [K1, K2]. Ayrıca [K1].', sources, 'Kaynaklar', {
      warnings: new Map([['K1', 'Künye henüz doğrulanmadı']]),
    });
    const body = out.split('\n\n')[0] ?? '';
    expect(body).toBe(
      `Bkz. (Y. 3. HD 2020/1234 E.; TBK m. 344) ${mark('Künye henüz doğrulanmadı')}. ` +
        `Ayrıca (Y. 3. HD 2020/1234 E.) ${mark('Künye henüz doğrulanmadı')}.`,
    );
    expect(out).toContain(`- TBK m. 344 — Kira bedelinin belirlenmesi\n`);
  });

  it('sohbette olmayan etiket her zaman işaretlenir', () => {
    const out = serializeForCopy('Uydurma [K9].', sources, 'Kaynaklar');
    expect(out).toBe(`Uydurma [K9] ${mark(MISSING_SOURCE_NOTE)}.`);
  });

  it('etiketsiz yazılmış karar künyesi işaretlenir (uydurma içtihat riski)', () => {
    const text =
      'Yargıtay 9. Hukuk Dairesi 2019/4567 E., 2020/890 K. sayılı kararında da böyle denmiştir.';
    const out = serializeForCopy(text, sources, 'Kaynaklar', { untaggedKunyeToday: TODAY });
    expect(out).toBe(
      `Yargıtay 9. Hukuk Dairesi 2019/4567 E., 2020/890 K. ${mark(UNTAGGED_KUNYE_NOTE)} sayılı kararında da böyle denmiştir.`,
    );
  });

  it('etiketli ve doğrulanmış kaynakla aynı esas numaralı künye işaretlenmez', () => {
    const text = 'Yargıtay 3. Hukuk Dairesi 2020/1234 E. sayılı kararında [K1] böyle denmiştir.';
    const out = serializeForCopy(text, sources, 'Kaynaklar', { untaggedKunyeToday: TODAY });
    expect(out).not.toContain(COPY_WARNING_LABEL);
  });

  it('aynı esas numarası uyarılı kaynağa aitse etiketsiz künye de işaretlenir', () => {
    const text = 'Yargıtay 3. Hukuk Dairesi 2020/1234 E. sayılı kararı [K1].';
    const out = serializeForCopy(text, sources, 'Kaynaklar', {
      untaggedKunyeToday: TODAY,
      warnings: new Map([['K1', 'Resmî kaynakta bulunamadı']]),
    });
    expect(out).toContain(`2020/1234 E. ${mark(UNTAGGED_KUNYE_NOTE)}`);
    expect(out).toContain(`(Y. 3. HD 2020/1234 E.) ${mark('Resmî kaynakta bulunamadı')}`);
  });

  it('kanun maddesi atfı ve düz metin işaretlenmez; boş metin boş kalır', () => {
    const opts = { untaggedKunyeToday: TODAY };
    expect(serializeForCopy('TBK m. 344 uyarınca artış sınırlıdır.', sources, 'K', opts)).toBe(
      'TBK m. 344 uyarınca artış sınırlıdır.',
    );
    expect(serializeForCopy('', sources, 'K', opts)).toBe('');
  });

  it('aynı paragrafta iki etiketsiz künyenin ikisi de işaretlenir', () => {
    const text = 'Yargıtay 9. HD 2019/4567 E. ve Yargıtay 3. HD 2018/11 E. kararları.';
    const out = serializeForCopy(text, new Map(), 'K', { untaggedKunyeToday: TODAY });
    expect(out.split(COPY_WARNING_LABEL).length - 1).toBe(2);
  });
});
