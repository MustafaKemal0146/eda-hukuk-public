// Tek tık yedek: kimlik bilgisi taşımayan tutarlı kopya, doğrulamalı geri yükleme (yanlış dosya, bozuk,
// daha yeni sürüm, eski sürümün göçü), geri yükleme öncesi kopya ve HTTP uçları. Veri sentetiktir.
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SourceBackend } from '@eda/ai';
import { createLogger } from '@eda/observability/logger';
import { afterEach, describe, expect, it } from 'vitest';
import { createKisiselApp } from '../src/app.ts';
import { DecisionArchive } from '../src/archive.ts';
import { Backup, PRE_RESTORE_FILE, RestoreError } from '../src/backup.ts';
import { CaseStore } from '../src/cases.ts';
import { createChatDeps } from '../src/deps.ts';
import { DocumentStore } from '../src/documents.ts';
import { FileStore } from '../src/files.ts';
import { Settings } from '../src/settings.ts';
import { SqliteChatPersistence, Store } from '../src/store.ts';
import { decisionDoc } from './helpers/decision.ts';

const PORT = 8790;
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = `sk-ant-api03-${'y'.repeat(40)}`;
const logger = createLogger({ service: 'test', destination: { write: () => undefined } });
const ACTOR = { orgId: 'kisisel', userId: 'kisisel' };

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'eda-yedek-'));
  dirs.push(d);
  return d;
}

/** Ayarları, bir sohbeti ve bir dilekçesi olan kurulum. */
async function filled(dataDir: string, title: string) {
  const store = Store.open(dataDir);
  const settings = new Settings(store);
  settings.setApiKey(KEY);
  settings.mcpToken();
  settings.pseudonymKey();
  const chats = new SqliteChatPersistence(store);
  await chats.create(ACTOR, crypto.randomUUID());
  new DocumentStore(store).create(crypto.randomUUID(), { title, markdown: `${title} metni.` });
  return { store, settings };
}

describe('yedek', () => {
  it('yedek SQLite dosyasıdır; API ve MCP anahtarı içermez, takma ad anahtarı içerir', async () => {
    const dir = tempDir();
    const { store, settings } = await filled(dir, 'Kira dilekçesi');
    const bytes = new Backup(store, dir).create();
    expect(new TextDecoder('latin1').decode(bytes.subarray(0, 15))).toBe('SQLite format 3');
    const file = join(tempDir(), 'y.db');
    writeFileSync(file, bytes);
    const copy = new DatabaseSync(file);
    const keys = (copy.prepare('SELECT key FROM settings').all() as { key: string }[]).map(
      (r) => r.key,
    );
    expect(keys).toEqual(['pseudonym_key']);
    expect(copy.prepare('SELECT title FROM documents').get()).toEqual({ title: 'Kira dilekçesi' });
    copy.close();
    // Anahtar ham baytlarda da kalmaz (silinen sayfalar VACUUM ile temizlenir).
    expect(Buffer.from(bytes).includes(Buffer.from(KEY))).toBe(false);
    expect(Buffer.from(readFileSync(join(dir, 'eda-hukuk.db'))).length).toBeGreaterThan(0);
    expect(settings.apiKey()).toBe(KEY); // kaynak dokunulmadan kalır
  });

  it('geri yükleme: veri değişir, anahtarlar kalır, öncesinin kopyası bırakılır', async () => {
    const a = tempDir();
    const src = await filled(a, 'Eski bilgisayardaki dilekçe');
    const pseudo = Buffer.from(src.settings.pseudonymKey()).toString('hex');
    new DecisionArchive(src.store).put(
      decisionDoc('7000001', ['künye', 'Kıdem tazminatı kararı.']),
    );
    const srcCases = new CaseStore(src.store);
    const kase = srcCases.create(crypto.randomUUID(), { title: 'Taşınan dosya' });
    srcCases.addParty(kase.id, crypto.randomUUID(), {
      side: 'muvekkil',
      kind: 'kisi',
      name: 'Zerrin Aksöz',
    });
    srcCases.addDate(kase.id, crypto.randomUUID(), {
      title: 'Duruşma',
      date: '2027-03-01',
      kind: 'durusma',
    });
    const bytes = new Backup(src.store, a).create();

    const b = tempDir();
    const dst = await filled(b, 'Silinecek dilekçe');
    new DecisionArchive(dst.store).put(
      decisionDoc('7000002', ['künye', 'İhbar tazminatı kararı.']),
    );
    const otherKey = `sk-ant-api03-${'z'.repeat(40)}`;
    dst.settings.setApiKey(otherKey);
    const token = dst.settings.mcpToken();
    const result = new Backup(dst.store, b).restore(bytes);
    expect(result).toEqual({ sohbet: 1, dilekce: 1, ek: 0 });
    expect(new DocumentStore(dst.store).list().map((d) => d.title)).toEqual([
      'Eski bilgisayardaki dilekçe',
    ]);
    // Dava klasörleri (taraf ve tarihleriyle) de taşınır.
    const moved = new CaseStore(dst.store).list('2026-12-31');
    expect(moved.map((x) => x.title)).toEqual(['Taşınan dosya']);
    expect(new CaseStore(dst.store).get(moved[0]?.id ?? '').parties.map((p) => p.name)).toEqual([
      'Zerrin Aksöz',
    ]);
    // Karar arşivi de yedekteki hâline döner; tam metin dizini birlikte gelir.
    const archive = new DecisionArchive(dst.store);
    expect(archive.search('kidem').items.map((i) => i.documentId)).toEqual(['7000001']);
    expect(archive.search('ihbar').total).toBe(0);
    expect(dst.settings.apiKey()).toBe(otherKey);
    expect(dst.settings.mcpToken()).toBe(token);
    expect(Buffer.from(dst.settings.pseudonymKey()).toString('hex')).toBe(pseudo);
    const pre = new DatabaseSync(join(b, PRE_RESTORE_FILE));
    expect(pre.prepare('SELECT title FROM documents').get()).toEqual({
      title: 'Silinecek dilekçe',
    });
    pre.close();
    expect(statSync(join(b, PRE_RESTORE_FILE)).mode & 0o777).toBe(0o600);
  });

  it('yanlış, bozuk ve daha yeni sürüm dosyası reddedilir; veri değişmez', async () => {
    const dir = tempDir();
    const { store } = await filled(dir, 'Kalacak dilekçe');
    const backup = new Backup(store, dir);
    const good = backup.create();
    const reason = (bytes: Uint8Array) => {
      try {
        backup.restore(bytes);
        return 'kabul';
      } catch (err) {
        return err instanceof RestoreError ? err.reason : String(err);
      }
    };
    expect(reason(new TextEncoder().encode('merhaba dünya'))).toBe('tur');
    expect(reason(good.subarray(0, 300))).toBe('bozuk');

    // Başka bir uygulamanın SQLite dosyası.
    const other = join(tempDir(), 'baska.db');
    const odb = new DatabaseSync(other);
    odb.exec('CREATE TABLE notes (x TEXT)');
    odb.close();
    expect(reason(new Uint8Array(readFileSync(other)))).toBe('tur');

    // Gelecekteki bir sürümün yedeği.
    const future = join(tempDir(), 'yeni.db');
    writeFileSync(future, good);
    const fdb = new DatabaseSync(future);
    fdb.exec('PRAGMA user_version = 99');
    fdb.close();
    expect(reason(new Uint8Array(readFileSync(future)))).toBe('yeni_surum');

    expect(new DocumentStore(store).list().map((d) => d.title)).toEqual(['Kalacak dilekçe']);
  });

  it('eski sürüm (dilekçe tablosu olmayan) yedek göç edilip yüklenir', async () => {
    const old = join(tempDir(), 'eski.db');
    const odb = new DatabaseSync(old);
    // Sürüm 2 şeması: dilekçe tablosu yok.
    odb.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, ui TEXT NOT NULL, llm TEXT NOT NULL, sources TEXT NOT NULL,
        llm_counts TEXT NOT NULL) STRICT;
      CREATE TABLE files (id TEXT PRIMARY KEY, conversation_id TEXT REFERENCES conversations (id)
        ON DELETE CASCADE, name TEXT NOT NULL, file_type TEXT NOT NULL, mime_type TEXT NOT NULL,
        text TEXT NOT NULL, page_count INTEGER, page_offsets TEXT NOT NULL, size INTEGER NOT NULL,
        ocr INTEGER NOT NULL, created_at INTEGER NOT NULL) STRICT;
      INSERT INTO conversations VALUES ('c1', 'Eski sohbet', 1, 2, '[]', '[]', '[]', '{}');
      PRAGMA user_version = 2;`);
    odb.close();
    const dir = tempDir();
    const { store } = await filled(dir, 'Silinecek');
    const r = new Backup(store, dir).restore(new Uint8Array(readFileSync(old)));
    expect(r).toEqual({ sohbet: 1, dilekce: 0, ek: 0 });
    expect(store.db.prepare('SELECT id, title FROM conversations').all()).toEqual([
      { id: 'c1', title: 'Eski sohbet' },
    ]);
  });

  it('bir saatten eski geçici dosyalar temizlenir', async () => {
    const dir = tempDir();
    const { store } = await filled(dir, 'x');
    const backup = new Backup(store, dir);
    backup.create(); // geçici klasörü oluşturur
    const stale = join(dir, 'gecici', 'yedek-kalinti.db');
    writeFileSync(stale, 'x');
    const old = (Date.now() - 2 * 3_600_000) / 1000;
    utimesSync(stale, old, old);
    writeFileSync(join(dir, 'gecici', 'yeni.db'), 'x');
    expect(backup.cleanup()).toBe(1);
  });
});

describe('yedek HTTP uçları', () => {
  async function setup() {
    const dir = tempDir();
    const { store, settings } = await filled(dir, 'Uçtan uca dilekçe');
    const files = new FileStore(store);
    const documents = new DocumentStore(store);
    const backup = new Backup(store, dir);
    const uuid = () => crypto.randomUUID();
    const chat = createChatDeps({
      store,
      settings,
      logger,
      backend: { searchDecisions: async () => ({ results: [] }) } as unknown as SourceBackend,
      attachments: files,
      uuid,
      gateEnv: { edaEnv: 'test', mockLlm: true, devRealLlm: null },
    });
    const app = createKisiselApp({
      port: PORT,
      chat,
      settings,
      verifyKey: async () => 'ok',
      logger,
      version: '0.0.0-test',
      dataDir: dir,
      files,
      documents,
      backup,
      archive: new DecisionArchive(store),
      cases: new CaseStore(store),
      udf: {
        status: async () => ({ durum: 'python_yok', bulunan: null }),
        setup: async () => ({ durum: 'python_yok', bulunan: null }),
        render: async () => new Uint8Array(),
      },
      now: () => new Date('2026-12-23T10:00:00Z'),
      ocr: { recognize: async () => '' },
      uiDir: null,
      uuid,
    });
    const req = (path: string, init: RequestInit = {}) => app.request(`${BASE}${path}`, init);
    return { req, documents };
  }

  it('indir: dosya adı tarihli; başka siteden açılış reddedilir', async () => {
    const { req, documents } = await setup();
    const ok = await req('/api/yedek', { headers: { 'sec-fetch-site': 'same-origin' } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-disposition')).toBe(
      'attachment; filename="eda-hukuk-yedek-2026-12-23.db"',
    );
    expect((await req('/api/yedek', { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(
      403,
    );
    const id = documents.list()[0]?.id ?? '';
    expect(
      (await req(`/api/belgeler/${id}/word`, { headers: { 'sec-fetch-site': 'cross-site' } }))
        .status,
    ).toBe(403);
    // Adres çubuğundan açılış (none) ve tarayıcı dışı istemci (başlıksız) serbest.
    expect((await req('/api/yedek', { headers: { 'sec-fetch-site': 'none' } })).status).toBe(200);
  });

  it('geri yükle: geçerli yedek kabul, yanlış dosya Türkçe iletiyle 422, başka site 403', async () => {
    const { req } = await setup();
    const bytes = new Uint8Array(await (await req('/api/yedek')).arrayBuffer());
    const send = (data: Uint8Array, headers: Record<string, string> = {}) => {
      const form = new FormData();
      form.set('dosya', new File([Buffer.from(data)], 'yedek.db'));
      return req('/api/yedek/geri-yukle', { method: 'POST', body: form, headers });
    };
    const ok = await send(bytes);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ sohbet: 1, dilekce: 1, ek: 0 });
    const bad = await send(new TextEncoder().encode('değil'));
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({
      error: { reason: 'tur', message: 'Bu dosya bir E.D.A Hukuk yedeği değil.' },
    });
    const cross = await send(bytes, { origin: 'https://kotu.example' });
    expect(cross.status).toBe(403);
  });
});
