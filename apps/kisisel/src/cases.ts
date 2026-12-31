// Dava klasörleri (yerel): bir dosyanın tarafları, elle girilen süre ve duruşma tarihleri, dosyaya bağlı
// sohbet ve dilekçeler. Taraf adları iki iş görür:
//  1. KVKK maskeleme sözlüğü: yapay zekâya giden metinde bu adlar (ve TC kimlik / vergi no, dosya esas
//     numarası) takma ada çevrilir. Sözlüksüz maskeleme adı yalnız tahminle yakalar; adı kullanıcı
//     verince kaçırma riski düşer. Sözlük tüm dosyaların taraflarından kurulur: bir dosyanın adı başka
//     dosyanın sohbetinde geçse de gizlenir.
//  2. Çıkar çatışması uyarısı: aynı kişi bir dosyada müvekkil, ötekinde karşı taraf ise uyarılır.
// Süreler kullanıcı tarafından girilir; uygulama süre HESAPLAMAZ (kurallar hukukçu onayından geçmedi).
import type { DatabaseSync } from 'node:sqlite';
import type { DictionaryProvider } from '@eda/ai';
import { AppError } from '@eda/contracts/errors';
import { nodeKvkkCrypto } from '@eda/crypto/kvkk-port';
import {
  type CompiledDictionary,
  compileDictionary,
  type DictionaryInput,
  sourcesFromInput,
} from '@eda/kvkk';
import type { Store } from './store.ts';

export const PARTY_SIDES = ['muvekkil', 'karsi', 'diger'] as const;
export type PartySide = (typeof PARTY_SIDES)[number];
export const PARTY_KINDS = ['kisi', 'kurum'] as const;
export type PartyKind = (typeof PARTY_KINDS)[number];
export const DATE_KINDS = ['sure', 'durusma'] as const;
export type DateKind = (typeof DATE_KINDS)[number];

export const MAX_CASE_TITLE = 200;
export const MAX_NAME = 200;
export const MAX_NOTE = 20_000;

export type CaseSummary = {
  id: string;
  title: string;
  court: string | null;
  esasNo: string | null;
  updatedAt: number;
  /** Tamamlanmamış en yakın tarih (bugün veya sonrası değilse de gösterilir: geçmiş süre uyarıdır). */
  nextDate: { title: string; date: string; kind: DateKind } | null;
};

export type Party = {
  id: string;
  side: PartySide;
  kind: PartyKind;
  name: string;
  tckn: string | null;
  vkn: string | null;
};

export type CaseDate = { id: string; title: string; date: string; kind: DateKind; done: boolean };

export type CaseDetail = CaseSummary & {
  notes: string;
  parties: Party[];
  dates: CaseDate[];
  conversations: { id: string; title: string | null; updatedAt: number }[];
  documents: { id: string; title: string; updatedAt: number }[];
};

export type Conflict = { caseId: string; caseTitle: string; side: PartySide; name: string };

type CaseRow = {
  id: string;
  title: string;
  court: string | null;
  esas_no: string | null;
  notes: string;
  updated_at: number;
};

/** Ad karşılaştırması: Türkçe küçük harf, aksan ve noktalama atılır, boşluk tekleşir. */
export function nameKey(name: string): string {
  return name
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ı/g, 'i')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const clean = (s: string | null | undefined, max: number): string | null => {
  const t = (s ?? '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
  return t === '' ? null : t;
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function checkDay(date: string): string {
  if (!ISO_DAY.test(date) || Number.isNaN(new Date(`${date}T00:00:00Z`).getTime())) {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: 'tarih', issue: 'invalid_format' }],
    });
  }
  return date;
}

/** Karşı yanlar: müvekkil ↔ karşı taraf. "Diğer" (tanık, bilirkişi…) çatışma doğurmaz. */
function opposed(a: PartySide, b: PartySide): boolean {
  return (a === 'muvekkil' && b === 'karsi') || (a === 'karsi' && b === 'muvekkil');
}

export class CaseStore {
  readonly #db: DatabaseSync;
  #dict: { compiled: CompiledDictionary | null } | null = null;

  constructor(store: Store) {
    this.#db = store.db;
  }

  // ---- dosyalar

  create(
    id: string,
    input: { title?: string | null; court?: string | null; esasNo?: string | null },
    now = Date.now(),
  ): CaseDetail {
    this.#db
      .prepare(
        'INSERT INTO cases (id, title, court, esas_no, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        clean(input.title, MAX_CASE_TITLE) ?? 'Adsız dosya',
        clean(input.court, MAX_CASE_TITLE),
        clean(input.esasNo, 64),
        '',
        now,
        now,
      );
    this.#dict = null;
    return this.get(id);
  }

  list(today: string): CaseSummary[] {
    const rows = this.#db
      .prepare(
        'SELECT id, title, court, esas_no, notes, updated_at FROM cases ORDER BY updated_at DESC',
      )
      .all() as CaseRow[];
    return rows.map((r) => this.#summary(r, today));
  }

  get(id: string, today = new Date().toISOString().slice(0, 10)): CaseDetail {
    const r = this.#row(id);
    const parties = (
      this.#db
        .prepare(
          'SELECT id, side, kind, name, tckn, vkn FROM case_parties WHERE case_id = ? ORDER BY created_at, id',
        )
        .all(id) as Party[]
    ).map((p) => ({ ...p }));
    const dates = this.#dates(id);
    const conversations = (
      this.#db
        .prepare(
          'SELECT id, title, updated_at FROM conversations WHERE case_id = ? ORDER BY updated_at DESC',
        )
        .all(id) as { id: string; title: string | null; updated_at: number }[]
    ).map((c) => ({ id: c.id, title: c.title, updatedAt: c.updated_at }));
    const documents = (
      this.#db
        .prepare(
          'SELECT id, title, updated_at FROM documents WHERE case_id = ? ORDER BY updated_at DESC',
        )
        .all(id) as { id: string; title: string; updated_at: number }[]
    ).map((d) => ({ id: d.id, title: d.title, updatedAt: d.updated_at }));
    return { ...this.#summary(r, today), notes: r.notes, parties, dates, conversations, documents };
  }

  update(
    id: string,
    input: {
      title?: string | null;
      court?: string | null;
      esasNo?: string | null;
      notes?: string | null;
    },
    now = Date.now(),
  ): CaseDetail {
    const r = this.#row(id);
    this.#db
      .prepare(
        'UPDATE cases SET title = ?, court = ?, esas_no = ?, notes = ?, updated_at = ? WHERE id = ?',
      )
      .run(
        input.title !== undefined ? (clean(input.title, MAX_CASE_TITLE) ?? 'Adsız dosya') : r.title,
        input.court !== undefined ? clean(input.court, MAX_CASE_TITLE) : r.court,
        input.esasNo !== undefined ? clean(input.esasNo, 64) : r.esas_no,
        input.notes !== undefined ? (input.notes ?? '').slice(0, MAX_NOTE) : r.notes,
        now,
        id,
      );
    if (input.esasNo !== undefined) this.#dict = null;
    return this.get(id);
  }

  /** Dosya silinir; bağlı sohbet ve dilekçeler kalır (dosyasız olur). */
  remove(id: string): boolean {
    const r = this.#db.prepare('DELETE FROM cases WHERE id = ?').run(id);
    this.#dict = null;
    return Number(r.changes) > 0;
  }

  // ---- taraflar

  addParty(
    caseId: string,
    id: string,
    input: {
      side: PartySide;
      kind: PartyKind;
      name: string;
      tckn?: string | null;
      vkn?: string | null;
    },
    now = Date.now(),
  ): { party: Party; conflicts: Conflict[] } {
    this.#row(caseId);
    const name = clean(input.name, MAX_NAME);
    if (name === null) {
      throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'ad', issue: 'required' }] });
    }
    // Önce doğrula, sonra sakla: kırpma geçersiz numarayı geçerli gibi göstermesin.
    const tckn = clean(input.tckn, 64);
    const vkn = clean(input.vkn, 64);
    if (tckn !== null && !/^\d{11}$/.test(tckn)) {
      throw new AppError('VALIDATION_FAILED', {
        fields: [{ path: 'tckn', issue: 'invalid_format' }],
      });
    }
    if (vkn !== null && !/^\d{10}$/.test(vkn)) {
      throw new AppError('VALIDATION_FAILED', {
        fields: [{ path: 'vkn', issue: 'invalid_format' }],
      });
    }
    const party: Party = { id, side: input.side, kind: input.kind, name, tckn, vkn };
    const conflicts = this.conflictsFor(caseId, party);
    this.#db
      .prepare(
        `INSERT INTO case_parties (id, case_id, side, kind, name, name_key, tckn, vkn, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, caseId, party.side, party.kind, name, nameKey(name), tckn, vkn, now);
    this.#touch(caseId, now);
    this.#dict = null;
    return { party, conflicts };
  }

  removeParty(caseId: string, partyId: string, now = Date.now()): boolean {
    const r = this.#db
      .prepare('DELETE FROM case_parties WHERE id = ? AND case_id = ?')
      .run(partyId, caseId);
    if (Number(r.changes) === 0) return false;
    this.#touch(caseId, now);
    this.#dict = null;
    return true;
  }

  /**
   * Çıkar çatışması: aynı kişi/kurum (ad veya TC kimlik / vergi no eşleşmesi) başka bir dosyada karşı
   * yanda. Ad eşleşmesi tam ad üzerinden yapılır (Türkçe katlanmış); kısaltma ve takma ad yakalanmaz.
   */
  conflictsFor(caseId: string, party: Pick<Party, 'side' | 'name' | 'tckn' | 'vkn'>): Conflict[] {
    if (party.side === 'diger') return [];
    const rows = this.#db
      .prepare(
        `SELECT p.side, p.name, c.id AS case_id, c.title AS case_title FROM case_parties p
         JOIN cases c ON c.id = p.case_id
         WHERE p.case_id <> ? AND (p.name_key = ? OR (p.tckn IS NOT NULL AND p.tckn = ?) OR (p.vkn IS NOT NULL AND p.vkn = ?))`,
      )
      .all(caseId, nameKey(party.name), party.tckn ?? '', party.vkn ?? '') as {
      side: PartySide;
      name: string;
      case_id: string;
      case_title: string;
    }[];
    return rows
      .filter((r) => opposed(party.side, r.side))
      .map((r) => ({ caseId: r.case_id, caseTitle: r.case_title, side: r.side, name: r.name }));
  }

  // ---- tarihler (elle)

  addDate(
    caseId: string,
    id: string,
    input: { title: string; date: string; kind: DateKind },
    now = Date.now(),
  ): CaseDate {
    this.#row(caseId);
    const title = clean(input.title, MAX_NAME);
    if (title === null) {
      throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'baslik', issue: 'required' }] });
    }
    const date = checkDay(input.date);
    this.#db
      .prepare(
        'INSERT INTO case_dates (id, case_id, title, date, kind, done, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
      )
      .run(id, caseId, title, date, input.kind, now);
    this.#touch(caseId, now);
    return { id, title, date, kind: input.kind, done: false };
  }

  setDateDone(caseId: string, dateId: string, done: boolean, now = Date.now()): boolean {
    const r = this.#db
      .prepare('UPDATE case_dates SET done = ? WHERE id = ? AND case_id = ?')
      .run(done ? 1 : 0, dateId, caseId);
    if (Number(r.changes) === 0) return false;
    this.#touch(caseId, now);
    return true;
  }

  removeDate(caseId: string, dateId: string, now = Date.now()): boolean {
    const r = this.#db
      .prepare('DELETE FROM case_dates WHERE id = ? AND case_id = ?')
      .run(dateId, caseId);
    if (Number(r.changes) === 0) return false;
    this.#touch(caseId, now);
    return true;
  }

  // ---- bağlantılar

  linkConversation(caseId: string, conversationId: string): void {
    this.#row(caseId);
    this.#db
      .prepare('UPDATE conversations SET case_id = ? WHERE id = ?')
      .run(caseId, conversationId);
  }

  linkDocument(caseId: string, documentId: string): void {
    this.#row(caseId);
    this.#db.prepare('UPDATE documents SET case_id = ? WHERE id = ?').run(caseId, documentId);
  }

  // ---- maskeleme sözlüğü

  /** Tüm dosyaların taraflarından KVKK sözlüğü; taraf veya esas no değişince yeniden derlenir. */
  dictionary(): DictionaryProvider {
    return { current: () => this.#compiled() };
  }

  /** Sözlük girdisi (yalnız test ve tanı): müvekkiller `clients`, diğerleri `parties`. */
  dictionaryInput(): DictionaryInput {
    const parties = this.#db
      .prepare(
        'SELECT id, case_id, side, kind, name, tckn, vkn FROM case_parties ORDER BY created_at, id',
      )
      .all() as (Party & { case_id: string })[];
    const cases = this.#db.prepare('SELECT id, esas_no FROM cases').all() as {
      id: string;
      esas_no: string | null;
    }[];
    const split = (name: string) => {
      const ws = name.split(' ');
      return ws.length < 2
        ? { firstName: name }
        : { firstName: ws.slice(0, -1).join(' '), lastName: ws[ws.length - 1] as string };
    };
    return {
      clients: parties
        .filter((p) => p.side === 'muvekkil')
        .map((p) => ({
          id: p.id,
          kind: p.kind === 'kisi' ? ('person' as const) : ('entity' as const),
          ...(p.kind === 'kisi' ? split(p.name) : { entityName: p.name }),
          ...(p.tckn ? { tckn: p.tckn } : {}),
          ...(p.vkn ? { vkn: p.vkn } : {}),
        })),
      parties: parties
        .filter((p) => p.side !== 'muvekkil')
        .map((p) => ({
          id: p.id,
          clientId: null,
          role: p.side === 'karsi' ? ('defendant' as const) : ('third_party' as const),
          kind: p.kind === 'kisi' ? ('person' as const) : ('entity' as const),
          ...(p.kind === 'kisi' ? split(p.name) : { entityName: p.name }),
        })),
      cases: cases.map((c) => ({ id: c.id, ...(c.esas_no ? { esasNo: c.esas_no } : {}) })),
    };
  }

  #compiled(): CompiledDictionary | null {
    if (this.#dict) return this.#dict.compiled;
    const input = this.dictionaryInput();
    const empty =
      input.clients.length === 0 && input.parties.length === 0 && input.cases.length === 0;
    const compiled = empty
      ? null
      : compileDictionary(sourcesFromInput(input, { maskOwnCaseNumber: true }), {
          crypto: nodeKvkkCrypto,
        });
    this.#dict = { compiled };
    return compiled;
  }

  // ---- iç

  #row(id: string): CaseRow {
    const r = this.#db
      .prepare('SELECT id, title, court, esas_no, notes, updated_at FROM cases WHERE id = ?')
      .get(id) as CaseRow | undefined;
    if (!r) throw new AppError('CASE_NOT_FOUND');
    return r;
  }

  #touch(id: string, now: number): void {
    this.#db.prepare('UPDATE cases SET updated_at = ? WHERE id = ?').run(now, id);
  }

  #dates(caseId: string): CaseDate[] {
    return (
      this.#db
        .prepare(
          'SELECT id, title, date, kind, done FROM case_dates WHERE case_id = ? ORDER BY date, created_at',
        )
        .all(caseId) as { id: string; title: string; date: string; kind: DateKind; done: number }[]
    ).map((d) => ({ id: d.id, title: d.title, date: d.date, kind: d.kind, done: d.done === 1 }));
  }

  #summary(r: CaseRow, today: string): CaseSummary {
    const open = this.#dates(r.id).filter((d) => !d.done);
    // Önce geçmiş ama tamamlanmamış (kaçmış olabilir), yoksa bugünden sonraki ilk tarih.
    const overdue = open.find((d) => d.date < today);
    const next = overdue ?? open.find((d) => d.date >= today) ?? null;
    return {
      id: r.id,
      title: r.title,
      court: r.court,
      esasNo: r.esas_no,
      updatedAt: r.updated_at,
      nextDate: next ? { title: next.title, date: next.date, kind: next.kind } : null,
    };
  }
}
