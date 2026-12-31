// Karar arşivi: okunan karar yerelde saklanır, ikinci kez portala gidilmez, internetsiz aranır.
import type { DecisionDoc, SourceBackend } from '@eda/ai';
import { describe, expect, it } from 'vitest';
import {
  archivingBackend,
  DecisionArchive,
  foldTr,
  isCompleteDecision,
  queryTerms,
  SEARCH_PAGE_SIZE,
  snippetOf,
} from '../src/archive.ts';
import { Store } from '../src/store.ts';
import { decisionDoc } from './helpers/decision.ts';

const KIDEM = decisionDoc('1000001', [
  'T.C. YARGITAY 9. HUKUK DAİRESİ',
  'Davacı işçinin KIDEM tazminatı talebi, iş sözleşmesinin haklı nedenle feshi gerekçesiyle kabul edilmiştir.\n\nİşveren vekilinin temyiz itirazları yerinde değildir.',
]);
const TAHLIYE = decisionDoc(
  '1000002',
  [
    'T.C. YARGITAY 3. HUKUK DAİRESİ',
    'Tahliye taahhüdü kiralananın tesliminden sonra verilmelidir.',
  ],
  { chamber: '3. Hukuk Dairesi', esas_no: '2019/77', karar_no: '2019/88', title: 'Y. 3. HD' },
);

describe('Türkçe katlama ve arama terimleri', () => {
  it('İ/I/ı aynı harfe iner, aksan atılır, uzunluk korunur', () => {
    for (const t of ['KIDEM', 'kıdem', 'İŞE İADE', 'Çağrı Gümüş', 'emoji 🙂 var']) {
      expect(foldTr(t).length).toBe(t.length);
    }
    expect(foldTr('KIDEM')).toBe('kidem');
    expect(foldTr('İŞE İADE')).toBe('ise iade');
    expect(foldTr('Çağrı Gümüş')).toBe('cagri gumus');
  });

  it('sorgu terimleri tekrarsız, yalnız harf ve rakam', () => {
    expect(queryTerms('  Kıdem   tazminatı, kıdem! 2020/1234 ')).toEqual([
      'kidem',
      'tazminati',
      '2020',
      '1234',
    ]);
    expect(queryTerms('"" ()*')).toEqual([]);
  });

  it('parça özgün metinden, eşleşmeler işaretli', () => {
    const text = 'Davacı işçinin KIDEM tazminatı talebi kabul edilmiştir.';
    const s = snippetOf(text, ['kidem']);
    expect(s?.text).toBe(text);
    const [a, b] = s?.marks[0] ?? [0, 0];
    expect(s?.text.slice(a, b)).toBe('KIDEM');
    expect(snippetOf(text, ['yok'])).toBeNull();
    // Kelime ortasındaki geçiş eşleşme sayılmaz (FTS önek mantığı).
    expect(snippetOf('ihtikidem', ['kidem'])).toBeNull();
  });
});

describe('DecisionArchive', () => {
  it('tam karar yazılır ve aynen okunur; kısmi veya metinsiz belge yazılmaz', () => {
    const a = new DecisionArchive(Store.open(':memory:'));
    expect(a.put(KIDEM)).toBe(true);
    expect(a.get({ source: 'bedesten', documentId: '1000001' })).toEqual(KIDEM);
    const partial = {
      ...TAHLIYE,
      sections: TAHLIYE.sections.map((s) => ({ ...s, markdown: s.no === 1 ? s.markdown : null })),
    };
    expect(isCompleteDecision(partial)).toBe(false);
    expect(a.put(partial)).toBe(false);
    expect(
      a.put({ ...TAHLIYE, text_status: 'text_unavailable', sections: [], total_sections: 0 }),
    ).toBe(false);
    expect(a.count()).toBe(1);
  });

  it('internetsiz arama: "kidem" kıdem kararını bulur, esas numarasıyla da bulunur', () => {
    const a = new DecisionArchive(Store.open(':memory:'));
    a.put(KIDEM, 1);
    a.put(TAHLIYE, 2);
    const r = a.search('kidem tazminat');
    expect(r.total).toBe(1);
    expect(r.items[0]?.documentId).toBe('1000001');
    const snip = r.items[0]?.snippet;
    expect(snip?.marks.map(([x, y]) => snip.text.slice(x, y))).toEqual(['KIDEM', 'tazminatı']);
    expect(a.search('2019/77').items.map((i) => i.documentId)).toEqual(['1000002']);
    expect(a.search('olmayan kelime').total).toBe(0);
  });

  it('boş sorgu en son okunanları sırayla verir; sayfalama çalışır', () => {
    const a = new DecisionArchive(Store.open(':memory:'));
    for (let i = 0; i < SEARCH_PAGE_SIZE + 3; i += 1) {
      a.put(decisionDoc(`2${String(i).padStart(6, '0')}`, ['künye', `metin ${i}`]), i);
    }
    const p1 = a.search('');
    expect(p1.total).toBe(SEARCH_PAGE_SIZE + 3);
    expect(p1.items).toHaveLength(SEARCH_PAGE_SIZE);
    expect(p1.items[0]?.documentId).toBe(`2${String(SEARCH_PAGE_SIZE + 2).padStart(6, '0')}`);
    expect(a.search('', 2).items).toHaveLength(3);
    expect(a.search('metin', 2).items).toHaveLength(3);
  });

  it('yeniden yazım dizini tazeler; silme dizinden de siler', () => {
    const a = new DecisionArchive(Store.open(':memory:'));
    a.put(KIDEM);
    a.put(decisionDoc('1000001', ['künye', 'yeni metin ihbar tazminatı']));
    expect(a.search('kidem').total).toBe(0);
    expect(a.search('ihbar').total).toBe(1);
    expect(a.count()).toBe(1);
    expect(a.delete({ source: 'bedesten', documentId: '1000001' })).toBe(true);
    expect(a.search('ihbar').total).toBe(0);
    expect(a.delete({ source: 'bedesten', documentId: '1000001' })).toBe(false);
  });

  it('kötü sorgu karakterleri FTS sözdizimini bozmaz', () => {
    const a = new DecisionArchive(Store.open(':memory:'));
    a.put(KIDEM);
    for (const q of ['"', 'kidem"', 'NEAR(', 'a OR', '*', 'kidem AND -x']) {
      expect(() => a.search(q)).not.toThrow();
    }
  });
});

describe('archivingBackend', () => {
  function counting(doc: DecisionDoc) {
    const calls: (number | null)[] = [];
    const inner = {
      searchDecisions: async () => ({ results: [], hasMore: false, stale: false }),
      getDecision: async (_s: string, _id: string, section: number | null) => {
        calls.push(section);
        return section === null
          ? doc
          : {
              ...doc,
              sections: doc.sections.map((x) => ({
                ...x,
                markdown: x.no === section ? x.markdown : null,
              })),
            };
      },
    } as unknown as SourceBackend;
    return { inner, calls };
  }
  const signal = new AbortController().signal;

  it('ilk okumada portala bir kez gider ve arşive yazar; sonrakiler portala gitmez', async () => {
    const archive = new DecisionArchive(Store.open(':memory:'));
    const { inner, calls } = counting(KIDEM);
    const b = archivingBackend(inner, archive);
    expect(await b.getDecision('bedesten', '1000001', null, signal)).toEqual(KIDEM);
    expect(await b.getDecision('bedesten', '1000001', null, signal)).toEqual(KIDEM);
    const one = await b.getDecision('bedesten', '1000001', 2, signal);
    expect(one.sections.map((s) => s.markdown !== null)).toEqual([false, true]);
    expect(calls).toEqual([null]);
  });

  it('tek bölüm istense de portaldan tam metin alınır (tek istek), istenen bölüm döner', async () => {
    const archive = new DecisionArchive(Store.open(':memory:'));
    const { inner, calls } = counting(KIDEM);
    const b = archivingBackend(inner, archive);
    const one = await b.getDecision('bedesten', '1000001', 1, signal);
    expect(one.sections.map((s) => s.markdown !== null)).toEqual([true, false]);
    expect(calls).toEqual([null]);
    expect(archive.count()).toBe(1);
  });

  it('metni olmayan karar arşivlenmez, her seferinde portala sorulur', async () => {
    const archive = new DecisionArchive(Store.open(':memory:'));
    const empty = {
      ...KIDEM,
      text_status: 'text_unavailable' as const,
      sections: [],
      total_sections: 0,
    };
    const { inner, calls } = counting(empty);
    const b = archivingBackend(inner, archive);
    await b.getDecision('bedesten', '1000001', null, signal);
    await b.getDecision('bedesten', '1000001', null, signal);
    expect(calls).toEqual([null, null]);
    expect(archive.count()).toBe(0);
  });
});
