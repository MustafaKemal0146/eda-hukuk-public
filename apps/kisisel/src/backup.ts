// Tek tık yedek: sohbetler, ekler ve dilekçeler tek bir SQLite dosyasında indirilir; aynı dosya başka bir
// bilgisayarda (ya da yeniden kurulumdan sonra) geri yüklenir.
//
// - Yedek `VACUUM INTO` ile tutarlı bir anlık kopyadır (yazma sürerken de bozulmaz).
// - API anahtarı ve MCP anahtarı yedeğe girmez: dosya paylaşılırsa kimlik bilgisi sızmasın. Takma ad
//   anahtarı girer; eski sohbetlerdeki maskeleme etiketleri yeni kurulumda da aynı kalsın.
// - Geri yükleme önce dosyayı doğrular (SQLite imzası, bütünlük, sürüm; eski sürüm yedeği göç edilir),
//   sonra mevcut verinin kopyasını `geri-yukleme-oncesi.db` olarak bırakır ve tek işlemde değiştirir.
//   Ayarlar (anahtarlar) olduğu gibi kalır.
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CARRIED_SETTING_KEYS, SECRET_SETTING_KEYS } from './settings.ts';
import { Store } from './store.ts';

export const MAX_BACKUP_BYTES = 256 * 1024 * 1024;
export const PRE_RESTORE_FILE = 'geri-yukleme-oncesi.db';
export const BACKUP_MIME = 'application/vnd.sqlite3';

/** Yabancı anahtar sırasıyla: önce ebeveyn tablo. */
const TABLES = [
  'cases',
  'case_parties',
  'case_dates',
  'conversations',
  'files',
  'documents',
  'decisions',
] as const;
const SQLITE_MAGIC = 'SQLite format 3\0';

export type RestoreReason = 'tur' | 'bozuk' | 'yeni_surum' | 'buyuk';

const MESSAGES: Readonly<Record<RestoreReason, string>> = {
  tur: 'Bu dosya bir E.D.A Hukuk yedeği değil.',
  bozuk: 'Yedek dosyası bozuk ya da eksik. Başka bir yedek deneyin.',
  yeni_surum:
    'Bu yedek E.D.A Hukuk’un daha yeni bir sürümüyle alınmış. Uygulamayı güncelleyip yeniden deneyin.',
  buyuk: 'Yedek dosyası çok büyük (en fazla 256 MB).',
};

export class RestoreError extends Error {
  readonly reason: RestoreReason;
  constructor(reason: RestoreReason) {
    super(MESSAGES[reason]);
    this.name = 'RestoreError';
    this.reason = reason;
  }
}

export type RestoreResult = { sohbet: number; dilekce: number; ek: number };

const sqlString = (s: string) => `'${s.replaceAll("'", "''")}'`;

export class Backup {
  readonly #store: Store;
  readonly #dataDir: string;

  constructor(store: Store, dataDir: string) {
    this.#store = store;
    this.#dataDir = dataDir;
  }

  #workDir(): string {
    const dir = join(this.#dataDir, 'gecici');
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** Çöken bir işlemden kalmış geçici dosyalar (bir saatten eski) silinir; açılışta çağrılır. */
  cleanup(now = Date.now(), olderThanMs = 3_600_000): number {
    const dir = join(this.#dataDir, 'gecici');
    if (!existsSync(dir)) return 0;
    let n = 0;
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (now - statSync(path).mtimeMs > olderThanMs) {
        rmSync(path, { force: true });
        n += 1;
      }
    }
    return n;
  }

  /** Yedek baytları (kimlik bilgileri çıkarılmış). */
  create(): Uint8Array {
    const file = join(this.#workDir(), `yedek-${randomUUID()}.db`);
    try {
      this.#store.db.exec(`VACUUM INTO ${sqlString(file)}`);
      chmodSync(file, 0o600);
      const copy = new DatabaseSync(file);
      try {
        const marks = SECRET_SETTING_KEYS.map(() => '?').join(', ');
        copy.prepare(`DELETE FROM settings WHERE key IN (${marks})`).run(...SECRET_SETTING_KEYS);
        // Silinen değer sayfalarda kalmasın.
        copy.exec('VACUUM');
      } finally {
        copy.close();
      }
      return new Uint8Array(readFileSync(file));
    } finally {
      rmSync(file, { force: true });
    }
  }

  /** Doğrular, mevcut veriyi kopyalar ve yedekteki sohbet/ek/dilekçelerle değiştirir. */
  restore(bytes: Uint8Array): RestoreResult {
    if (bytes.byteLength > MAX_BACKUP_BYTES) throw new RestoreError('buyuk');
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, SQLITE_MAGIC.length));
    if (head !== SQLITE_MAGIC) throw new RestoreError('tur');

    const dir = this.#workDir();
    const file = join(dir, `geri-${randomUUID()}.db`);
    writeFileSync(file, bytes, { mode: 0o600 });
    try {
      this.#validate(file);
      const pre = join(this.#dataDir, PRE_RESTORE_FILE);
      rmSync(pre, { force: true });
      this.#store.db.exec(`VACUUM INTO ${sqlString(pre)}`);
      chmodSync(pre, 0o600);
      return this.#replace(file);
    } finally {
      rmSync(file, { force: true });
      rmSync(`${file}-wal`, { force: true });
      rmSync(`${file}-shm`, { force: true });
    }
  }

  /** Bütünlük, sürüm (eskiyse göç) ve beklenen tablolar. */
  #validate(file: string): void {
    let probe: DatabaseSync;
    try {
      probe = new DatabaseSync(file);
    } catch {
      throw new RestoreError('bozuk');
    }
    try {
      const check = probe.prepare('PRAGMA quick_check').get() as
        | { quick_check: string }
        | undefined;
      if (check?.quick_check !== 'ok') throw new RestoreError('bozuk');
      const names = new Set(
        (
          probe.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
            name: string;
          }[]
        ).map((r) => r.name),
      );
      // Sürüm 1'den beri var olan tablolar; yoksa başka bir uygulamanın veritabanıdır.
      if (!names.has('settings') || !names.has('conversations')) throw new RestoreError('tur');
    } catch (err) {
      if (err instanceof RestoreError) throw err;
      throw new RestoreError('bozuk');
    } finally {
      probe.close();
    }
    // Eski sürüm yedeği burada güncel şemaya göç eder; daha yenisi reddedilir.
    try {
      Store.openFile(file).close();
    } catch (err) {
      if (err instanceof Error && err.message.includes('daha yeni')) {
        throw new RestoreError('yeni_surum');
      }
      throw new RestoreError('bozuk');
    }
  }

  #replace(file: string): RestoreResult {
    const db = this.#store.db;
    db.exec(`ATTACH DATABASE ${sqlString(file)} AS yedek`);
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const t of [...TABLES].reverse()) db.exec(`DELETE FROM main.${t}`);
        for (const t of TABLES) {
          const cols = (db.prepare(`PRAGMA main.table_info(${t})`).all() as { name: string }[])
            .map((c) => `"${c.name}"`)
            .join(', ');
          db.exec(`INSERT INTO main.${t} (${cols}) SELECT ${cols} FROM yedek.${t}`);
        }
        // Karar arşivinin tam metin dizini (sanal tablo): satır kimlikleriyle birlikte taşınır.
        db.exec('DELETE FROM main.decisions_fts');
        db.exec(
          'INSERT INTO main.decisions_fts (rowid, head, body) SELECT rowid, head, body FROM yedek.decisions_fts',
        );
        for (const key of CARRIED_SETTING_KEYS) {
          db.prepare(
            `INSERT INTO main.settings (key, value) SELECT key, value FROM yedek.settings WHERE key = ?
             ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
          ).run(key);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    } finally {
      db.exec('DETACH DATABASE yedek');
    }
    const count = (t: string) =>
      Number((db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n);
    return { sohbet: count('conversations'), dilekce: count('documents'), ek: count('files') };
  }
}
