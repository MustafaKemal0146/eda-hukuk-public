// Yerel depo: tek SQLite dosyası (Node'un yerleşik `node:sqlite` modülü; ek kurulum yok). Ayarlar ve
// sohbetler burada tutulur. Sohbet geçişleri (düzenleme, yeniden üretim kırpması) kurumsal bellek
// deposuyla AYNI işlevlerdir (`@eda/assistant` `applyTurn`/`applyReplace`); burada yalnız kalıcılık var.
// Dosya ve klasör yalnız kullanıcıya açıktır (0700/0600); API anahtarı bu dosyadadır, dışarı gönderilmez.
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SourceRecord } from '@eda/ai';
import {
  applyReplace,
  applyTurn,
  type ChatActor,
  type ChatPersistence,
  type ChatRecord,
  type ChatSession,
  type ChatSummary,
  emptyRecord,
  type RegeneratedTurnRecord,
  sessionOf,
  type TurnRecord,
} from '@eda/assistant/chat/persistence';
import type { ModelMessage, UIMessage } from 'ai';

export const DB_FILE = 'eda-hukuk.db';
const SCHEMA_VERSION = 5;

const MIGRATIONS: readonly string[] = [
  `CREATE TABLE settings (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   ) STRICT;
   CREATE TABLE conversations (
     id TEXT PRIMARY KEY,
     title TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     ui TEXT NOT NULL,
     llm TEXT NOT NULL,
     sources TEXT NOT NULL,
     llm_counts TEXT NOT NULL
   ) STRICT;
   CREATE INDEX conversations_updated ON conversations (updated_at DESC);`,
  // 2: sohbet ekleri (yalnız çıkarılmış metin; özgün dosya baytı saklanmaz). Sohbet silinince ekleri
  // de silinir; sohbete bağlanmamış ek bir gün sonra temizlenir.
  `CREATE TABLE files (
     id TEXT PRIMARY KEY,
     conversation_id TEXT REFERENCES conversations (id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     file_type TEXT NOT NULL,
     mime_type TEXT NOT NULL,
     text TEXT NOT NULL,
     page_count INTEGER,
     page_offsets TEXT NOT NULL,
     size INTEGER NOT NULL,
     ocr INTEGER NOT NULL,
     created_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX files_conversation ON files (conversation_id);`,
  // 3: dilekçeler (editör JSON'u; `rev` iyimser eşzamanlılık için, iki sekme birbirini ezmesin).
  `CREATE TABLE documents (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     doc TEXT NOT NULL,
     rev INTEGER NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX documents_updated ON documents (updated_at DESC);`,
  // 4: karar arşivi (okunan kararın tam metni; resmî portala ikinci kez gidilmez) ve tam metin dizini.
  // Dizine Türkçe katlanmış metin yazılır (archive.ts `foldTr`); `rowid` = decisions.id.
  `CREATE TABLE decisions (
     id INTEGER PRIMARY KEY,
     source TEXT NOT NULL,
     document_id TEXT NOT NULL,
     short_kunye TEXT NOT NULL,
     title TEXT NOT NULL,
     court TEXT NOT NULL,
     decision_date TEXT,
     url TEXT NOT NULL,
     doc TEXT NOT NULL,
     body TEXT NOT NULL,
     fetched_at INTEGER NOT NULL,
     UNIQUE (source, document_id)
   ) STRICT;
   CREATE INDEX decisions_fetched ON decisions (fetched_at DESC);
   CREATE VIRTUAL TABLE decisions_fts USING fts5(head, body, tokenize = 'unicode61 remove_diacritics 2');`,
  // 5: dava klasörleri; taraflar (maskeleme sözlüğü ve çıkar çatışması), elle girilen süre/duruşma
  // tarihleri. Sohbet ve dilekçe bir dosyaya bağlanabilir; dosya silinince bağ kalkar, kendileri kalır.
  `CREATE TABLE cases (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     court TEXT,
     esas_no TEXT,
     notes TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX cases_updated ON cases (updated_at DESC);
   CREATE TABLE case_parties (
     id TEXT PRIMARY KEY,
     case_id TEXT NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
     side TEXT NOT NULL CHECK (side IN ('muvekkil', 'karsi', 'diger')),
     kind TEXT NOT NULL CHECK (kind IN ('kisi', 'kurum')),
     name TEXT NOT NULL,
     name_key TEXT NOT NULL,
     tckn TEXT,
     vkn TEXT,
     created_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX case_parties_case ON case_parties (case_id);
   CREATE INDEX case_parties_name ON case_parties (name_key);
   CREATE TABLE case_dates (
     id TEXT PRIMARY KEY,
     case_id TEXT NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
     title TEXT NOT NULL,
     date TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('sure', 'durusma')),
     done INTEGER NOT NULL,
     created_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX case_dates_case ON case_dates (case_id, date);
   ALTER TABLE conversations ADD COLUMN case_id TEXT REFERENCES cases (id) ON DELETE SET NULL;
   ALTER TABLE documents ADD COLUMN case_id TEXT REFERENCES cases (id) ON DELETE SET NULL;`,
];

type Row = {
  id: string;
  title: string | null;
  created_at: number;
  updated_at: number;
  ui: string;
  llm: string;
  sources: string;
  llm_counts: string;
};

export class Store {
  readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** `:memory:` testler içindir; aksi hâlde klasör (0700) ve dosya (0600) oluşturulur. */
  static open(dataDir: string | ':memory:'): Store {
    let db: DatabaseSync;
    if (dataDir === ':memory:') {
      db = new DatabaseSync(':memory:');
    } else {
      if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const file = join(dataDir, DB_FILE);
      db = new DatabaseSync(file);
      chmodSync(file, 0o600);
    }
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    const store = new Store(db);
    store.#migrate();
    return store;
  }

  /** Belirli bir dosyayı açar ve güncel şemaya göç eder (yedek doğrulama için). */
  static openFile(file: string): Store {
    const db = new DatabaseSync(file);
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    const store = new Store(db);
    try {
      store.#migrate();
    } catch (err) {
      db.close();
      throw err;
    }
    return store;
  }

  #migrate(): void {
    const current = Number(
      (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
    );
    if (current > SCHEMA_VERSION) {
      throw new Error('Veri dosyası bu sürümden daha yeni bir E.D.A Hukuk sürümüyle oluşturulmuş.');
    }
    for (let v = current; v < SCHEMA_VERSION; v++) {
      const sql = MIGRATIONS[v];
      if (sql === undefined) throw new Error(`eksik göç: ${v + 1}`);
      this.db.exec('BEGIN');
      try {
        this.db.exec(sql);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  deleteSetting(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  close(): void {
    this.db.close();
  }
}

function toRecord(row: Row): ChatRecord {
  return {
    id: row.id,
    createdAt: row.created_at,
    title: row.title,
    ui: JSON.parse(row.ui) as UIMessage[],
    llm: JSON.parse(row.llm) as ModelMessage[],
    sources: JSON.parse(row.sources) as SourceRecord[],
    llmCounts: new Map(Object.entries(JSON.parse(row.llm_counts) as Record<string, number>)),
  };
}

/**
 * Sohbet deposu. Tek kullanıcı olduğu için `actor` yok sayılır; RLS yerine dosya izinleri korur.
 * Her tur tek işlemde okunur-değiştirilir-yazılır (aynı sohbette eşzamanlı akış zaten `ActiveTurns` ile engelli).
 */
export class SqliteChatPersistence implements ChatPersistence {
  readonly kind = 'sqlite' as const;
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(store: Store, now: () => number = Date.now) {
    this.#db = store.db;
    this.#now = now;
  }

  #get(id: string): ChatRecord | null {
    const row = this.#db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as
      | Row
      | undefined;
    return row ? toRecord(row) : null;
  }

  #put(r: ChatRecord): void {
    this.#db
      .prepare(
        `UPDATE conversations
            SET title = ?, updated_at = ?, ui = ?, llm = ?, sources = ?, llm_counts = ?
          WHERE id = ?`,
      )
      .run(
        r.title,
        this.#now(),
        JSON.stringify(r.ui),
        JSON.stringify(r.llm),
        JSON.stringify(r.sources),
        JSON.stringify(Object.fromEntries(r.llmCounts)),
        r.id,
      );
  }

  #mutate(id: string, fn: (r: ChatRecord) => void): void {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const r = this.#get(id);
      if (r) {
        fn(r);
        this.#put(r);
      }
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  async create(_actor: ChatActor, id: string): Promise<void> {
    const r = emptyRecord(id, this.#now());
    this.#db
      .prepare(
        `INSERT INTO conversations (id, title, created_at, updated_at, ui, llm, sources, llm_counts)
         VALUES (?, NULL, ?, ?, '[]', '[]', '[]', '{}')`,
      )
      .run(r.id, r.createdAt, r.createdAt);
  }

  async remove(_actor: ChatActor, id: string): Promise<'deleted' | 'not_found' | 'legal_hold'> {
    const res = this.#db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    return Number(res.changes) > 0 ? 'deleted' : 'not_found';
  }

  async list(): Promise<ChatSummary[]> {
    const rows = this.#db
      .prepare(
        `SELECT id, title, created_at FROM conversations
          WHERE ui <> '[]' ORDER BY updated_at DESC, created_at DESC LIMIT 500`,
      )
      .all() as { id: string; title: string | null; created_at: number }[];
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async load(_actor: ChatActor, id: string): Promise<ChatSession | null> {
    const r = this.#get(id);
    return r ? sessionOf(r) : null;
  }

  async saveTurn(_actor: ChatActor, id: string, turn: TurnRecord): Promise<void> {
    this.#mutate(id, (r) => applyTurn(r, turn));
  }

  async replaceTurn(
    _actor: ChatActor,
    id: string,
    targetMessageId: string,
    turn: RegeneratedTurnRecord,
  ): Promise<void> {
    this.#mutate(id, (r) => {
      applyReplace(r, targetMessageId, turn);
    });
  }

  /** Boş kalmış (hiç tur yazılmamış) ve bir günden eski sohbetleri temizler. */
  pruneEmpty(olderThanMs = 86_400_000): number {
    const res = this.#db
      .prepare(`DELETE FROM conversations WHERE ui = '[]' AND created_at < ?`)
      .run(this.#now() - olderThanMs);
    return Number(res.changes);
  }
}
