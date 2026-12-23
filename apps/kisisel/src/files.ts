// Sohbet ekleri (yerel): yükleme anında metni çıkarılmış ek SQLite'a yazılır; ilk turda sohbete
// bağlanır. Kurumsal ek çözümüyle aynı sözleşme (`ChatAttachments`): başka sohbete bağlı ek görünmez
// (`FILE_NOT_FOUND`), sohbet silinince ekleri de silinir (yabancı anahtar, ON DELETE CASCADE).
import type { DatabaseSync } from 'node:sqlite';
import type { ChatAttachments, ResolvedAttachment } from '@eda/assistant/chat/ports';
import { AppError } from '@eda/contracts/errors';
import type { Extracted } from './extract/index.ts';
import type { Store } from './store.ts';

type FileRow = {
  id: string;
  conversation_id: string | null;
  name: string;
  file_type: string;
  mime_type: string;
  text: string;
  page_count: number | null;
  page_offsets: string;
  size: number;
  ocr: number;
  created_at: number;
};

export type StoredFile = {
  id: string;
  name: string;
  fileType: string;
  pageCount: number | null;
  chars: number;
  ocr: boolean;
};

/** Ek adı: yol ve denetim karakteri atılır, 200 karakterle sınırlanır (yalnız görüntü için). */
export function safeName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const clean = base
    .replace(/\p{Cc}/gu, '')
    .trim()
    .slice(0, 200);
  return clean === '' ? 'ek' : clean;
}

function toResolved(r: FileRow): ResolvedAttachment {
  return {
    fileId: r.id,
    name: r.name,
    fileType: r.file_type,
    mimeType: r.mime_type,
    text: r.text,
    pageCount: r.page_count,
    pageOffsets: JSON.parse(r.page_offsets) as number[],
    uploadedOn: new Date(r.created_at).toISOString().slice(0, 10),
  };
}

export class FileStore implements ChatAttachments {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(store: Store, now: () => number = Date.now) {
    this.#db = store.db;
    this.#now = now;
  }

  add(id: string, name: string, size: number, x: Extracted): StoredFile {
    this.#db
      .prepare(
        `INSERT INTO files (id, conversation_id, name, file_type, mime_type, text, page_count,
                            page_offsets, size, ocr, created_at)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        name,
        x.fileType,
        x.mimeType,
        x.text,
        x.pageCount,
        JSON.stringify(x.pageOffsets),
        size,
        x.ocr ? 1 : 0,
        this.#now(),
      );
    return {
      id,
      name,
      fileType: x.fileType,
      pageCount: x.pageCount,
      chars: x.text.length,
      ocr: x.ocr,
    };
  }

  /** Yalnız henüz sohbete bağlanmamış ek silinebilir (gönderilmiş mesajın eki sohbetle yaşar). */
  removeUnbound(id: string): boolean {
    const res = this.#db
      .prepare('DELETE FROM files WHERE id = ? AND conversation_id IS NULL')
      .run(id);
    return Number(res.changes) > 0;
  }

  #rows(ids: readonly string[]): Map<string, FileRow> {
    if (ids.length === 0) return new Map();
    const marks = ids.map(() => '?').join(', ');
    const rows = this.#db
      .prepare(`SELECT * FROM files WHERE id IN (${marks})`)
      .all(...ids) as FileRow[];
    return new Map(rows.map((r) => [r.id, r]));
  }

  async resolve(
    _actor: unknown,
    conversationId: string,
    ids: readonly string[],
  ): Promise<ResolvedAttachment[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const bind = this.#db.prepare(
        'UPDATE files SET conversation_id = ? WHERE id = ? AND conversation_id IS NULL',
      );
      for (const id of unique) bind.run(conversationId, id);
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
    const rows = this.#rows(unique);
    return unique.map((id) => {
      const r = rows.get(id);
      if (r === undefined || r.conversation_id !== conversationId) {
        throw new AppError('FILE_NOT_FOUND');
      }
      return toResolved(r);
    });
  }

  async resolveBound(
    _actor: unknown,
    conversationId: string,
    ids: readonly string[],
  ): Promise<ResolvedAttachment[]> {
    const rows = this.#rows([...new Set(ids)]);
    return [...rows.values()].filter((r) => r.conversation_id === conversationId).map(toResolved);
  }

  /** Sohbete hiç bağlanmamış, bir günden eski ekleri temizler (yarım kalmış yüklemeler). */
  pruneUnbound(olderThanMs = 86_400_000): number {
    const res = this.#db
      .prepare('DELETE FROM files WHERE conversation_id IS NULL AND created_at < ?')
      .run(this.#now() - olderThanMs);
    return Number(res.changes);
  }
}
