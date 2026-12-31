// Dava klasörleri: taraflar maskeleme sözlüğüne girer, çıkar çatışması uyarılır, tarihler elle girilir.
import { nodeKvkkCrypto } from '@eda/crypto/kvkk-port';
import { deriveConvKey, mask } from '@eda/kvkk';
import { describe, expect, it } from 'vitest';
import { CaseStore, nameKey } from '../src/cases.ts';
import { DocumentStore } from '../src/documents.ts';
import { SqliteChatPersistence, Store } from '../src/store.ts';

const TODAY = '2026-12-31';
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

function fresh() {
  const store = Store.open(':memory:');
  return { store, cases: new CaseStore(store) };
}

function maskedWith(store: CaseStore | null, text: string): string {
  const key = new Uint8Array(32).fill(7);
  const r = mask({
    segments: [{ id: 's1', text, origin: 'user_text' }],
    convKey: deriveConvKey(nodeKvkkCrypto, key, '11111111-1111-4111-8111-111111111111'),
    dictionary: store ? store.dictionary().current() : null,
    options: { tokenHashChars: 4, maskOwnCaseNumber: true },
    crypto: nodeKvkkCrypto,
  });
  return r.segments.map((s) => s.text).join('');
}

describe('dava klasörü kaydı', () => {
  it('oluştur, listele, güncelle; sil: bağlı sohbet ve dilekçe kalır', async () => {
    const { store, cases } = fresh();
    const c = cases.create(id(), {
      title: '  Kira  tespit ',
      court: 'Ankara 5. Sulh Hukuk',
      esasNo: '2026/77',
    });
    expect(c.title).toBe('Kira tespit');
    expect(cases.create(id(), {}).title).toBe('Adsız dosya');
    const chats = new SqliteChatPersistence(store);
    const conv = id();
    await chats.create({ userId: 'u', orgId: null } as never, conv);
    cases.linkConversation(c.id, conv);
    const doc = new DocumentStore(store).create(id(), { title: 'Dilekçe', markdown: 'Metin.' });
    cases.linkDocument(c.id, doc.id);
    const got = cases.get(c.id, TODAY);
    expect(got.conversations.map((x) => x.id)).toEqual([conv]);
    expect(got.documents.map((x) => x.id)).toEqual([doc.id]);
    expect(cases.update(c.id, { notes: 'Not', esasNo: null }).esasNo).toBeNull();
    expect(cases.list(TODAY)).toHaveLength(2);
    expect(cases.remove(c.id)).toBe(true);
    expect(cases.remove(c.id)).toBe(false);
    expect(() => cases.get(c.id)).toThrow();
    expect(store.db.prepare('SELECT case_id FROM conversations WHERE id = ?').get(conv)).toEqual({
      case_id: null,
    });
    expect(new DocumentStore(store).get(doc.id).title).toBe('Dilekçe');
  });

  it('taraf doğrulaması: ad zorunlu, TC kimlik 11, vergi no 10 hane', () => {
    const { cases } = fresh();
    const c = cases.create(id(), { title: 'D' });
    expect(() =>
      cases.addParty(c.id, id(), { side: 'muvekkil', kind: 'kisi', name: '  ' }),
    ).toThrow();
    expect(() =>
      cases.addParty(c.id, id(), { side: 'muvekkil', kind: 'kisi', name: 'A B', tckn: '123' }),
    ).toThrow();
    expect(() =>
      cases.addParty(c.id, id(), { side: 'karsi', kind: 'kurum', name: 'X', vkn: '12345678901' }),
    ).toThrow();
    expect(cases.get(c.id).parties).toHaveLength(0);
  });
});

describe('çıkar çatışması', () => {
  it('başka dosyada karşı yanda olan kişi uyarılır; ad Türkçe harf ve büyüklükten bağımsız', () => {
    const { cases } = fresh();
    const a = cases.create(id(), { title: 'Boşanma (Yılmaz)' });
    cases.addParty(a.id, id(), { side: 'muvekkil', kind: 'kisi', name: 'Ayşe Işık' });
    const b = cases.create(id(), { title: 'Alacak' });
    const r = cases.addParty(b.id, id(), { side: 'karsi', kind: 'kisi', name: 'AYŞE IŞIK' });
    expect(r.conflicts).toEqual([
      { caseId: a.id, caseTitle: 'Boşanma (Yılmaz)', side: 'muvekkil', name: 'Ayşe Işık' },
    ]);
  });

  it('TC kimlik eşleşmesi ad farklı olsa da yakalanır; aynı yan ve "diğer" çatışma değildir', () => {
    const { cases } = fresh();
    const a = cases.create(id(), { title: 'A' });
    cases.addParty(a.id, id(), {
      side: 'karsi',
      kind: 'kisi',
      name: 'Mehmet Kaya',
      tckn: '10000000146',
    });
    const b = cases.create(id(), { title: 'B' });
    expect(
      cases.addParty(b.id, id(), {
        side: 'muvekkil',
        kind: 'kisi',
        name: 'M. Kaya',
        tckn: '10000000146',
      }).conflicts,
    ).toHaveLength(1);
    expect(
      cases.addParty(b.id, id(), { side: 'karsi', kind: 'kisi', name: 'Mehmet Kaya' }).conflicts,
    ).toEqual([]);
    expect(
      cases.addParty(b.id, id(), { side: 'diger', kind: 'kisi', name: 'Mehmet Kaya' }).conflicts,
    ).toEqual([]);
  });

  it('aynı dosya içindeki taraf çatışma sayılmaz', () => {
    const { cases } = fresh();
    const a = cases.create(id(), { title: 'A' });
    cases.addParty(a.id, id(), { side: 'muvekkil', kind: 'kurum', name: 'Mavi Yapı' });
    expect(
      cases.addParty(a.id, id(), { side: 'karsi', kind: 'kurum', name: 'Mavi Yapı' }).conflicts,
    ).toEqual([]);
  });

  it('ad anahtarı: aksan, noktalama ve boşluk farkı yok sayılır', () => {
    expect(nameKey('  Çağrı   GÜMÜŞ-Öz ')).toBe(nameKey('cagri gumus oz'));
    expect(nameKey('IŞIK')).toBe(nameKey('ışık'));
  });
});

describe('elle tarihler', () => {
  it('tarih eklenir, sıralanır; geçmiş ve tamamlanmamış tarih önce gösterilir', () => {
    const { cases } = fresh();
    const c = cases.create(id(), { title: 'D' });
    cases.addDate(c.id, id(), { title: 'Duruşma', date: '2027-01-15', kind: 'durusma' });
    const late = cases.addDate(c.id, id(), {
      title: 'Cevap dilekçesi',
      date: '2026-12-20',
      kind: 'sure',
    });
    expect(cases.get(c.id, TODAY).nextDate).toEqual({
      title: 'Cevap dilekçesi',
      date: '2026-12-20',
      kind: 'sure',
    });
    expect(cases.setDateDone(c.id, late.id, true)).toBe(true);
    expect(cases.get(c.id, TODAY).nextDate?.title).toBe('Duruşma');
    expect(cases.get(c.id, TODAY).dates.map((d) => d.date)).toEqual(['2026-12-20', '2027-01-15']);
    expect(() =>
      cases.addDate(c.id, id(), { title: 'x', date: '2026-13-40', kind: 'sure' }),
    ).toThrow();
    expect(() =>
      cases.addDate(c.id, id(), { title: 'x', date: '31.12.2026', kind: 'sure' }),
    ).toThrow();
    expect(cases.removeDate(c.id, late.id)).toBe(true);
    expect(cases.setDateDone(c.id, late.id, false)).toBe(false);
  });
});

describe('maskeleme sözlüğü', () => {
  const TEXT =
    'Müvekkilimiz kuzey rüzgarı tekstil ile Zerrin Aksöz arasındaki 2026/777 esas sayılı dosya.';

  it('taraf adları ve dosya esas no sözlükle gizlenir; sözlüksüz kaçabilen adlar', () => {
    const { cases } = fresh();
    const c = cases.create(id(), { title: 'D', esasNo: '2026/777' });
    cases.addParty(c.id, id(), { side: 'muvekkil', kind: 'kurum', name: 'Kuzey Rüzgarı Tekstil' });
    cases.addParty(c.id, id(), { side: 'karsi', kind: 'kisi', name: 'Zerrin Aksöz' });
    const withDict = maskedWith(cases, TEXT);
    expect(withDict).not.toMatch(/kuzey rüzgarı/iu);
    expect(withDict).not.toMatch(/Aksöz/u);
    expect(withDict).not.toContain('2026/777');
    // Sözlüksüz: şirket adı (unvan eki yok, küçük harf) tahminle yakalanmaz; fark sözlükten gelir.
    expect(maskedWith(null, TEXT)).toMatch(/kuzey rüzgarı tekstil/iu);
  });

  it('boş dosyalarda sözlük yok (null); taraf eklenince/silinince sözlük yenilenir', () => {
    const { cases } = fresh();
    expect(cases.dictionary().current()).toBeNull();
    const c = cases.create(id(), { title: 'D' });
    const p = cases.addParty(c.id, id(), { side: 'karsi', kind: 'kisi', name: 'Zerrin Aksöz' });
    const v1 = cases.dictionary().current()?.version;
    expect(v1).toBeTruthy();
    cases.removeParty(c.id, p.party.id);
    expect(cases.dictionary().current()?.version).not.toBe(v1);
  });
});
