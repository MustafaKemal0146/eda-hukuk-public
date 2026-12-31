// Gönder öncesi kontrol: künye arşivle, alıntı karar metniyle karşılaştırılır; kalan işaretler yakalanır.
import { markdownToDoc } from '@eda/editor/office';
import { describe, expect, it } from 'vitest';
import { DecisionArchive } from '../src/archive.ts';
import { documentText, PRECHECK_QUOTE_MIN_CHARS, precheckDocument } from '../src/precheck.ts';
import { Store } from '../src/store.ts';
import { decisionDoc } from './helpers/decision.ts';

const TODAY = '2026-12-31';
const FESIH =
  'İşçinin devamsızlığı nedeniyle yapılan feshin haklı nedene dayandığı kabul edilmelidir ve kıdem tazminatı istemi reddedilmelidir.';

function setup() {
  const store = Store.open(':memory:');
  const archive = new DecisionArchive(store);
  archive.put(
    decisionDoc('2000001', [
      'T.C. YARGITAY 9. HUKUK DAİRESİ',
      `Somut olayda ${FESIH} Hüküm bozulmalıdır.`,
    ]),
  );
  return archive;
}

const check = (md: string, archive = setup()) =>
  precheckDocument(markdownToDoc(md), archive, TODAY);

describe('gönder öncesi kontrol', () => {
  it('arşivdeki karar ve içindeki alıntı sorunsuz sayılır', () => {
    const r = check(
      `Yargıtay 9. Hukuk Dairesi'nin 12.03.2021 tarihli, 2020/1234 E., 2021/567 K. sayılı kararında "${FESIH}" denilmiştir.`,
    );
    expect(r.sorun).toBe(0);
    expect(r.maddeler.map((m) => [m.tur, 'durum' in m ? m.durum : null])).toEqual([
      ['kunye', 'arsivde'],
      ['alinti', 'bulundu'],
    ]);
    const k = r.maddeler[0];
    expect(k?.tur === 'kunye' && k.karar).toEqual({
      kaynak: 'bedesten',
      id: '2000001',
      kunye: expect.stringContaining('2020/1234'),
    });
  });

  it('karar numarası yanlış yazılmış künye "farklı" olarak gösterilir', () => {
    const r = check('Yargıtay 9. HD, E. 2020/1234, K. 2021/999 sayılı kararı emsal niteliktedir.');
    expect(r.sorun).toBe(1);
    expect(r.maddeler[0]).toMatchObject({
      tur: 'kunye',
      durum: 'farkli',
      fark: ['karar'],
      dogru: { karar: '2021/567' },
    });
  });

  it('arşivde olmayan künye ve başka dairenin aynı numarası doğrulanmadı sayılır', () => {
    const r = check(
      'Yargıtay 4. Hukuk Dairesi E. 2020/1234 K. 2021/567 ve Yargıtay 12. Hukuk Dairesi E. 2018/55 K. 2019/66 sayılı kararlar.',
    );
    expect(r.maddeler.filter((m) => m.tur === 'kunye').map((m) => 'durum' in m && m.durum)).toEqual(
      ['dogrulanmadi', 'dogrulanmadi'],
    );
    expect(r.sorun).toBe(2);
  });

  it('kararda geçmeyen alıntı bulunamadı; arşivde karar yoksa denetlenemedi (sorun sayılmaz)', () => {
    const uydurma =
      'Bu cümle hiçbir Yargıtay kararında geçmeyen tamamen uydurma bir alıntıdır, dikkat.';
    const r = check(`Yargıtay 9. HD E. 2020/1234 K. 2021/567 sayılı kararda "${uydurma}" denildi.`);
    expect(r.maddeler.find((m) => m.tur === 'alinti')).toMatchObject({ durum: 'bulunamadi' });
    expect(r.sorun).toBe(1);

    const empty = new DecisionArchive(Store.open(':memory:'));
    const r2 = check(`Kanunda "${uydurma}" hükmü vardır.`, empty);
    expect(r2.maddeler).toEqual([{ tur: 'alinti', metin: uydurma, durum: 'denetlenemedi' }]);
    expect(r2.sorun).toBe(0);
  });

  it('kısa tırnak içi terim alıntı sayılmaz', () => {
    const r = check('Feshin "haklı nedene" dayandığı açıktır.');
    expect('haklı nedene'.length).toBeLessThan(PRECHECK_QUOTE_MIN_CHARS);
    expect(r.maddeler).toEqual([]);
  });

  it('aktarımdan kalan uyarı işareti ve gizleme etiketi yakalanır; işaretin içi künye sayılmaz', () => {
    const r = check(
      'Davacı [KISI_AB2C] ile davalı arasında. Yargıtay 9. HD E. 2020/1234 K. 2021/567 [KONTROL EDİN: Künye henüz doğrulanmadı]',
    );
    expect(r.maddeler).toEqual([
      {
        tur: 'isaret',
        metin: '[KONTROL EDİN: Künye henüz doğrulanmadı]',
        not: 'Künye henüz doğrulanmadı',
      },
      { tur: 'maske', metin: '[KISI_AB2C]' },
      expect.objectContaining({ tur: 'kunye', durum: 'arsivde' }),
    ]);
    expect(r.sorun).toBe(2);
  });

  it('düz metin paragrafları boş satırla ayırır, boş paragraf atlanır', () => {
    expect(documentText(markdownToDoc('# Başlık\n\nBirinci\n\n\n\nİkinci'))).toBe(
      'Başlık\n\nBirinci\n\nİkinci',
    );
  });

  it('arşiv dizini numaraları kanonik verir', () => {
    const a = setup();
    a.put(decisionDoc('2000002', ['x', 'y'], { esas_no: 'E. 2019/0077', karar_no: '2019 / 88' }));
    expect(a.caseIndex().map((c) => [c.documentId, c.esas, c.karar])).toEqual(
      expect.arrayContaining([
        ['2000001', '2020/1234', '2021/567'],
        ['2000002', '2019/77', '2019/88'],
      ]),
    );
  });
});
