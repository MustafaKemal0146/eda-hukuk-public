// Karar arşivi (yerel): okunan her kararın tam metni SQLite'ta saklanır. Aynı karar bir daha resmî
// portala sorulmaz (siteye yük ve bekleme azalır), arşivde internetsiz tam metin araması yapılır.
// Karar metni sonradan değişmez; kayıt yalnız kullanıcı silerse gider. Kurumsal sürümde karar tam metni
// kalıcı saklanmaz (çok kullanıcılı sunucu); kişisel sürüm kullanıcının kendi bilgisayarıdır.
//
// Arama: FTS5 (unicode61, aksan kaldırma) + Türkçe katlama (İ/I/ı → i), böylece "kidem" "kıdem"i bulur.
// İndekse katlanmış metin yazılır; ekranda gösterilen parça özgün metinden aynı konumlarla kesilir
// (katlama harf harf yapıldığı için uzunluk korunur).
import type { DatabaseSync } from 'node:sqlite';
import { type DecisionDoc, decisionShortKunye, type SourceBackend } from '@eda/ai';
import { parseCaseNoText } from '@eda/legal/kunye';
import type { Store } from './store.ts';

export type DecisionKey = { source: DecisionDoc['source']; documentId: string };

export const DECISION_SOURCES: readonly DecisionDoc['source'][] = [
  'bedesten',
  'anayasa',
  'uyusmazlik',
];

/** Belge kimliği: portal kimlikleri harf, rakam ve birkaç işaretten oluşur; yol karakteri yok. */
export const DOCUMENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export const SEARCH_PAGE_SIZE = 20;
const SNIPPET_RADIUS = 110;
const QUERY_MAX_CHARS = 200;
const MAX_TERMS = 12;

export type ArchiveHit = {
  source: DecisionDoc['source'];
  documentId: string;
  shortKunye: string;
  title: string;
  court: string;
  decisionDate: string | null;
  url: string;
  fetchedAt: number;
  /** Özgün metinden parça ve içindeki eşleşmelerin konumları (`[başlangıç, bitiş)`). */
  snippet: { text: string; marks: [number, number][] } | null;
};

export type ArchiveSearchResult = { total: number; items: ArchiveHit[] };

/** Künye denetimi için arşivdeki kararın numaraları (kanonik esas/karar, ör. "2020/1234"). */
export type ArchivedCase = {
  source: DecisionDoc['source'];
  documentId: string;
  shortKunye: string;
  chamber: string;
  esas: string | null;
  karar: string | null;
  date: string | null;
};

type Row = {
  id: number;
  source: string;
  document_id: string;
  short_kunye: string;
  title: string;
  court: string;
  decision_date: string | null;
  url: string;
  doc: string;
  body: string;
  fetched_at: number;
};

/** Harf harf Türkçe katlama: küçük harf (tr), aksan atılır, ı → i. Uzunluk korunur. */
export function foldTr(text: string): string {
  let out = '';
  for (const ch of text) {
    const low = ch.toLocaleLowerCase('tr-TR').normalize('NFD');
    let c = low.length > 0 ? (low[0] as string) : ch;
    if (c === 'ı') c = 'i';
    // Tek kod birimi yerine iki birimlik karakter (ör. emoji) aynen kalır: uzunluk değişmesin.
    out += c.length === ch.length ? c : ch;
  }
  return out;
}

/** Kararın düz tam metni: bölümler sırasıyla, boş satırla. */
export function decisionText(doc: Pick<DecisionDoc, 'sections'>): string {
  return doc.sections
    .map((s) => s.markdown ?? '')
    .filter((t) => t !== '')
    .join('\n\n');
}

/** Arşive yazılabilir mi: metin var ve tüm bölümler dolu (tek bölüm isteğiyle gelen kısmi belge değil). */
export function isCompleteDecision(doc: DecisionDoc): boolean {
  return (
    doc.text_status === 'ok' &&
    doc.sections.length > 0 &&
    doc.sections.length === doc.total_sections &&
    doc.sections.every((s) => s.markdown !== null)
  );
}

/** Kullanıcı sorgusundan arama terimleri (katlanmış; harf veya rakam dizileri). */
export function queryTerms(query: string): string[] {
  const terms = foldTr(query.slice(0, QUERY_MAX_CHARS)).match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(terms)].slice(0, MAX_TERMS);
}

/** FTS5 sorgusu: her terim tırnaklı önek araması, hepsi birlikte (VE). */
function ftsQuery(terms: readonly string[]): string {
  return terms.map((t) => `"${t.replaceAll('"', '""')}"*`).join(' ');
}

/** Özgün metinden ilk eşleşme çevresinde parça; içindeki tüm terim geçişleri işaretlenir. */
export function snippetOf(
  text: string,
  terms: readonly string[],
): { text: string; marks: [number, number][] } | null {
  if (terms.length === 0 || text === '') return null;
  const folded = foldTr(text);
  let first = -1;
  for (const t of terms) {
    const at = findWord(folded, t, 0);
    if (at !== -1 && (first === -1 || at < first)) first = at;
  }
  if (first === -1) return null;
  let start = Math.max(0, first - SNIPPET_RADIUS);
  let end = Math.min(text.length, first + SNIPPET_RADIUS);
  // Kelime ortasından başlamasın/bitmesin.
  while (start > 0 && /\S/u.test(text[start - 1] ?? '')) start -= 1;
  while (end < text.length && /\S/u.test(text[end] ?? '')) end += 1;
  const window = folded.slice(start, end);
  const marks: [number, number][] = [];
  for (const t of terms) {
    for (let at = findWord(window, t, 0); at !== -1; at = findWord(window, t, at + t.length)) {
      const wordEnd = wordEndAt(window, at + t.length);
      marks.push([at, wordEnd]);
    }
  }
  marks.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const m of marks) {
    const last = merged.at(-1);
    if (last && m[0] <= last[1]) last[1] = Math.max(last[1], m[1]);
    else merged.push([m[0], m[1]]);
  }
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  const shift = prefix.length;
  return {
    // Satır sonları boşluğa çevrilir (karakter başına; konumlar değişmez).
    text: `${prefix}${text.slice(start, end).replace(/\s/g, ' ')}${suffix}`,
    marks: merged.map(([a, b]) => [a + shift, b + shift]),
  };
}

/** Terimin kelime başında geçtiği ilk konum (FTS önek eşleşmesiyle aynı mantık). */
function findWord(hay: string, term: string, from: number): number {
  for (let at = hay.indexOf(term, from); at !== -1; at = hay.indexOf(term, at + 1)) {
    if (at === 0 || !/[\p{L}\p{N}]/u.test(hay[at - 1] ?? '')) return at;
  }
  return -1;
}

function wordEndAt(hay: string, from: number): number {
  let end = from;
  while (end < hay.length && /[\p{L}\p{N}]/u.test(hay[end] ?? '')) end += 1;
  return end;
}

export class DecisionArchive {
  readonly #db: DatabaseSync;

  constructor(store: Store) {
    this.#db = store.db;
  }

  /** Tam karar arşive yazılır (varsa yenilenir). Kısmi veya metinsiz belge yazılmaz. */
  put(doc: DecisionDoc, now: number = Date.now()): boolean {
    if (!isCompleteDecision(doc)) return false;
    const body = decisionText(doc);
    const shortKunye = decisionShortKunye(doc);
    const stored: DecisionDoc = { ...doc, snippet: null };
    this.#db.exec('BEGIN');
    try {
      const prev = this.#db
        .prepare('SELECT id FROM decisions WHERE source = ? AND document_id = ?')
        .get(doc.source, doc.document_id) as { id: number } | undefined;
      let id: number;
      if (prev) {
        id = prev.id;
        this.#db
          .prepare(
            `UPDATE decisions SET short_kunye = ?, title = ?, court = ?, decision_date = ?, url = ?,
               doc = ?, body = ?, fetched_at = ? WHERE id = ?`,
          )
          .run(
            shortKunye,
            doc.title,
            doc.court,
            doc.decision_date,
            doc.url,
            JSON.stringify(stored),
            body,
            now,
            id,
          );
        this.#db.prepare('DELETE FROM decisions_fts WHERE rowid = ?').run(id);
      } else {
        const r = this.#db
          .prepare(
            `INSERT INTO decisions (source, document_id, short_kunye, title, court, decision_date,
               url, doc, body, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            doc.source,
            doc.document_id,
            shortKunye,
            doc.title,
            doc.court,
            doc.decision_date,
            doc.url,
            JSON.stringify(stored),
            body,
            now,
          );
        id = Number(r.lastInsertRowid);
      }
      const head = [
        shortKunye,
        doc.title,
        doc.court,
        doc.chamber ?? '',
        doc.esas_no ?? '',
        doc.karar_no ?? '',
      ].join(' ');
      this.#db
        .prepare('INSERT INTO decisions_fts (rowid, head, body) VALUES (?, ?, ?)')
        .run(id, foldTr(head), foldTr(body));
      this.#db.exec('COMMIT');
      return true;
    } catch (e) {
      this.#db.exec('ROLLBACK');
      throw e;
    }
  }

  get(key: DecisionKey): DecisionDoc | null {
    const row = this.#db
      .prepare('SELECT doc FROM decisions WHERE source = ? AND document_id = ?')
      .get(key.source, key.documentId) as { doc: string } | undefined;
    return row ? (JSON.parse(row.doc) as DecisionDoc) : null;
  }

  delete(key: DecisionKey): boolean {
    this.#db.exec('BEGIN');
    try {
      const row = this.#db
        .prepare('SELECT id FROM decisions WHERE source = ? AND document_id = ?')
        .get(key.source, key.documentId) as { id: number } | undefined;
      if (!row) {
        this.#db.exec('COMMIT');
        return false;
      }
      this.#db.prepare('DELETE FROM decisions_fts WHERE rowid = ?').run(row.id);
      this.#db.prepare('DELETE FROM decisions WHERE id = ?').run(row.id);
      this.#db.exec('COMMIT');
      return true;
    } catch (e) {
      this.#db.exec('ROLLBACK');
      throw e;
    }
  }

  /**
   * Arşivdeki tüm kararların künye numaraları (gönder öncesi künye denetimi). Metin okunmaz; kişisel
   * arşiv birkaç bin kararla sınırlı kalır, tek sorgu yeter.
   */
  caseIndex(): ArchivedCase[] {
    const rows = this.#db
      .prepare(
        `SELECT source, document_id, short_kunye, decision_date,
           coalesce(json_extract(doc, '$.chamber'), court) AS chamber,
           json_extract(doc, '$.esas_no') AS esas, json_extract(doc, '$.karar_no') AS karar
         FROM decisions`,
      )
      .all() as {
      source: string;
      document_id: string;
      short_kunye: string;
      decision_date: string | null;
      chamber: string | null;
      esas: string | null;
      karar: string | null;
    }[];
    return rows.map((r) => ({
      source: r.source as DecisionDoc['source'],
      documentId: r.document_id,
      shortKunye: r.short_kunye,
      chamber: r.chamber ?? '',
      esas: r.esas ? (parseCaseNoText(r.esas, 'esas').esas?.canon ?? null) : null,
      karar: r.karar ? (parseCaseNoText(r.karar, 'karar').karar?.canon ?? null) : null,
      date: r.decision_date,
    }));
  }

  count(): number {
    return (this.#db.prepare('SELECT count(*) AS n FROM decisions').get() as { n: number }).n;
  }

  /**
   * Sorgu boşsa en son okunanlar; doluysa tam metin araması (alaka sırası, bm25; künye satırı metinden
   * ağır basar). Sayfa 1'den başlar.
   */
  search(query: string, page = 1): ArchiveSearchResult {
    const terms = queryTerms(query);
    const offset = (Math.max(1, Math.floor(page)) - 1) * SEARCH_PAGE_SIZE;
    if (terms.length === 0) {
      const rows = this.#db
        .prepare(
          `SELECT id, source, document_id, short_kunye, title, court, decision_date, url, doc, body,
             fetched_at FROM decisions ORDER BY fetched_at DESC LIMIT ? OFFSET ?`,
        )
        .all(SEARCH_PAGE_SIZE, offset) as Row[];
      return { total: this.count(), items: rows.map((r) => this.#hit(r, [])) };
    }
    const match = ftsQuery(terms);
    const total = (
      this.#db
        .prepare('SELECT count(*) AS n FROM decisions_fts WHERE decisions_fts MATCH ?')
        .get(match) as { n: number }
    ).n;
    const rows = this.#db
      .prepare(
        `SELECT d.id, d.source, d.document_id, d.short_kunye, d.title, d.court, d.decision_date, d.url,
           d.doc, d.body, d.fetched_at
         FROM decisions_fts f JOIN decisions d ON d.id = f.rowid
         WHERE decisions_fts MATCH ? ORDER BY bm25(decisions_fts, 5.0, 1.0) LIMIT ? OFFSET ?`,
      )
      .all(match, SEARCH_PAGE_SIZE, offset) as Row[];
    return { total, items: rows.map((r) => this.#hit(r, terms)) };
  }

  #hit(r: Row, terms: readonly string[]): ArchiveHit {
    return {
      source: r.source as DecisionDoc['source'],
      documentId: r.document_id,
      shortKunye: r.short_kunye,
      title: r.title,
      court: r.court,
      decisionDate: r.decision_date,
      url: r.url,
      fetchedAt: r.fetched_at,
      snippet: snippetOf(r.body, terms),
    };
  }
}

/**
 * Kaynak arka ucunu arşivle sarar: karar arşivdeyse portala gidilmez; değilse tam metin bir kez
 * getirilir (portal zaten tüm kararı indirir), arşive yazılır ve istenen biçimde (tek bölüm veya tümü)
 * döner. Arama ve mevzuat istekleri aynen geçer.
 */
export function archivingBackend(inner: SourceBackend, archive: DecisionArchive): SourceBackend {
  return {
    ...inner,
    async getDecision(source, documentId, section, signal) {
      let doc = archive.get({ source, documentId });
      if (doc === null) {
        doc = await inner.getDecision(source, documentId, null, signal);
        archive.put(doc);
        if (!isCompleteDecision(doc))
          return section === null ? doc : inner.getDecision(source, documentId, section, signal);
      }
      if (section === null) return doc;
      if (section < 1 || section > doc.sections.length) {
        // Geçersiz bölüm: portalın kendi doğrulama hatası dönsün.
        return inner.getDecision(source, documentId, section, signal);
      }
      return {
        ...doc,
        sections: doc.sections.map((s) => ({
          ...s,
          markdown: s.no === section ? s.markdown : null,
        })),
      };
    },
  };
}
