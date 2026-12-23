// Dilekçeler (yerel): editör JSON'u SQLite'ta. Şema kurumsal editörle aynıdır (`@eda/editor`), bu yüzden
// her yazımda aynı doğrulama çalışır ve Word/UDF yazıcıları aynı yapıyı okur. `rev` her kayıtta bir artar;
// eski `rev` ile gelen kayıt reddedilir (iki sekme birbirinin yazdığını sessizce ezmesin).
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '@eda/contracts/errors';
import { markdownToDoc } from '@eda/editor/office';
import { hasErrors, schemaInvalidReason, validateDocJson } from '@eda/editor/validate';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { Store } from './store.ts';

export const MAX_TITLE_CHARS = 200;
export const DEFAULT_TITLE = 'Adsız dilekçe';

export type DocumentSummary = { id: string; title: string; updatedAt: number };
export type DocumentRecord = DocumentSummary & { doc: unknown; rev: number; createdAt: number };

type Row = {
  id: string;
  title: string;
  doc: string;
  rev: number;
  created_at: number;
  updated_at: number;
};

/** Başlık: denetim karakterleri atılır, kırpılır, boşsa varsayılan. */
export function cleanTitle(raw: string | null | undefined): string {
  const t = (raw ?? '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE_CHARS);
  return t === '' ? DEFAULT_TITLE : t;
}

/** Markdown'ın ilk başlığı (`# ...`) veya ilk satırı; yoksa varsayılan. Yeni metin üretilmez. */
export function titleFromMarkdown(markdown: string): string {
  const first = markdown
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '');
  if (first === undefined) return DEFAULT_TITLE;
  return cleanTitle(first.replace(/^#{1,6}\s+/, '').replace(/\*\*|__|\*/g, ''));
}

/** Editör JSON'unu doğrular; geçersizse `DOC_SCHEMA_INVALID` (sebebiyle). */
export function checkDoc(json: unknown): PMNode {
  const { doc, issues } = validateDocJson(json, { kind: 'petition', profile: 'user' });
  if (doc === null || hasErrors(issues)) {
    throw new AppError('DOC_SCHEMA_INVALID', {
      reason: schemaInvalidReason(issues) ?? 'node_invalid',
    });
  }
  return doc;
}

const toSummary = (r: Pick<Row, 'id' | 'title' | 'updated_at'>): DocumentSummary => ({
  id: r.id,
  title: r.title,
  updatedAt: r.updated_at,
});

export class DocumentStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(store: Store, now: () => number = Date.now) {
    this.#db = store.db;
    this.#now = now;
  }

  list(): DocumentSummary[] {
    const rows = this.#db
      .prepare('SELECT id, title, updated_at FROM documents ORDER BY updated_at DESC LIMIT 500')
      .all() as Pick<Row, 'id' | 'title' | 'updated_at'>[];
    return rows.map(toSummary);
  }

  get(id: string): DocumentRecord {
    const row = this.#db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new AppError('DOC_NOT_FOUND');
    return {
      ...toSummary(row),
      doc: JSON.parse(row.doc),
      rev: row.rev,
      createdAt: row.created_at,
    };
  }

  /** Markdown'dan (sohbetteki taslak) veya boş belge. */
  create(id: string, input: { title?: string | null; markdown?: string | null }): DocumentRecord {
    const markdown = input.markdown ?? '';
    const title =
      input.title != null && input.title.trim() !== ''
        ? cleanTitle(input.title)
        : markdown.trim() !== ''
          ? titleFromMarkdown(markdown)
          : DEFAULT_TITLE;
    const doc = markdownToDoc(markdown);
    checkDoc(doc);
    const now = this.#now();
    this.#db
      .prepare(
        'INSERT INTO documents (id, title, doc, rev, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
      )
      .run(id, title, JSON.stringify(doc), now, now);
    return this.get(id);
  }

  /** `rev` eşleşmezse `DOC_VERSION_CONFLICT` (güncel sürümle). */
  update(id: string, input: { rev: number; title?: string; doc?: unknown }): DocumentRecord {
    const current = this.get(id);
    if (current.rev !== input.rev) {
      throw new AppError('DOC_VERSION_CONFLICT', { meta: { currentVersion: current.rev } });
    }
    const title = input.title === undefined ? current.title : cleanTitle(input.title);
    const doc = input.doc === undefined ? current.doc : checkDoc(input.doc).toJSON();
    const res = this.#db
      .prepare(
        'UPDATE documents SET title = ?, doc = ?, rev = rev + 1, updated_at = ? WHERE id = ? AND rev = ?',
      )
      .run(title, JSON.stringify(doc), this.#now(), id, input.rev);
    if (res.changes === 0) {
      throw new AppError('DOC_VERSION_CONFLICT', { meta: { currentVersion: this.get(id).rev } });
    }
    return this.get(id);
  }

  remove(id: string): boolean {
    return this.#db.prepare('DELETE FROM documents WHERE id = ?').run(id).changes > 0;
  }
}
