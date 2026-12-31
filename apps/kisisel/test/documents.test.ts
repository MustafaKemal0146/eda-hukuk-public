// Dilekçeler: yerel depo, API (doğrulama, sürüm çakışması, CSRF, boyut) ve Word çıktısı. Veri sentetiktir.
import type { SourceBackend } from '@eda/ai';
import { createLogger } from '@eda/observability/logger';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { createKisiselApp } from '../src/app.ts';
import { DecisionArchive } from '../src/archive.ts';
import { Backup } from '../src/backup.ts';
import { CaseStore } from '../src/cases.ts';
import { createChatDeps } from '../src/deps.ts';
import { cleanTitle, DEFAULT_TITLE, DocumentStore, titleFromMarkdown } from '../src/documents.ts';
import { contentDisposition, fileStem } from '../src/export.ts';
import { FileStore } from '../src/files.ts';
import { Settings } from '../src/settings.ts';
import { Store } from '../src/store.ts';
import { ApiError, createApi, wordUrl } from '../ui/src/lib/api.ts';

const PORT = 8790;
const BASE = `http://127.0.0.1:${PORT}`;
const logger = createLogger({ service: 'test', destination: { write: () => undefined } });
const backend: SourceBackend = {
  searchDecisions: async () => ({ results: [] }) as never,
} as never;

function setup() {
  const store = Store.open(':memory:');
  const settings = new Settings(store);
  const uuid = () => crypto.randomUUID();
  const files = new FileStore(store);
  const documents = new DocumentStore(store);
  const backup = new Backup(store, '/yok');
  const chat = createChatDeps({
    store,
    settings,
    logger,
    backend,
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
    dataDir: '/yok',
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
    ocr: { recognize: async () => '' },
    uiDir: null,
    uuid,
  });
  const req = (path: string, init: RequestInit = {}) => app.request(`${BASE}${path}`, init);
  const json = (method: string, body: unknown, headers: Record<string, string> = {}) => ({
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { store, documents, req, json };
}

const TASLAK = `# Kira Tespit Davası Dilekçesi

**DAVACI:** [[Doldurulacak: Ad Soyad]]

Kiralananın aylık kira bedelinin *hak ve nakesafet* esasına göre tespitini talep ederiz.

1. Kira sözleşmesi
2. Bilirkişi incelemesi`;

describe('başlık ve dosya adı', () => {
  it('başlık temizlenir, boşsa varsayılan', () => {
    expect(cleanTitle('  Kira\u0007  davası \n dilekçesi ')).toBe('Kira davası dilekçesi');
    expect(cleanTitle('   ')).toBe(DEFAULT_TITLE);
    expect(cleanTitle('a'.repeat(500))).toHaveLength(200);
    expect(titleFromMarkdown(TASLAK)).toBe('Kira Tespit Davası Dilekçesi');
    expect(titleFromMarkdown('\n\n**DAVACI:** Ali')).toBe('DAVACI: Ali');
    expect(titleFromMarkdown('')).toBe(DEFAULT_TITLE);
  });

  it('dosya adı Türkçe karakteri korur, ASCII yedek taşır, yol ayracı taşımaz', () => {
    expect(fileStem('../../etc/passwd')).toBe('.. .. etc passwd');
    expect(fileStem('  ')).toBe('dilekce');
    const cd = contentDisposition('Şikâyet: İtiraz/Dilekçe', 'docx');
    expect(cd).toBe(
      `attachment; filename="Sik_yet Itiraz Dilekce.docx"; filename*=UTF-8''${encodeURIComponent('Şikâyet İtiraz Dilekçe.docx')}`,
    );
  });
});

describe('dilekçe API', () => {
  it('sohbet taslağından dilekçe: başlık, yapı, liste ve sürüm', async () => {
    const { req, json } = setup();
    const res = await req('/api/belgeler', json('POST', { markdown: TASLAK }));
    expect(res.status).toBe(201);
    const d = (await res.json()) as {
      id: string;
      baslik: string;
      rev: number;
      belge: { content: { content: { type: string }[] }[] };
    };
    expect(d.baslik).toBe('Kira Tespit Davası Dilekçesi');
    expect(d.rev).toBe(1);
    const types = d.belge.content.map((s) => s.content[0]?.type);
    expect(types).toEqual(['heading', 'paragraph', 'paragraph', 'orderedList']);

    const list = (await (await req('/api/belgeler')).json()) as { items: { id: string }[] };
    expect(list.items.map((i) => i.id)).toEqual([d.id]);
  });

  it('sohbet yanıtındaki kaynak listesi başlık + madde listesi olarak gelir (künye metniyle)', async () => {
    const { req, json } = setup();
    // Sohbet ekranının gönderdiği biçim: gövde + boş satır + "## Dayanılan kaynaklar" + madde satırları.
    const markdown =
      'Talep yerindedir (Y. 3. HD 2024/1234 E.).\n\n## Dayanılan kaynaklar\n- Y. 3. HD 2024/1234 E. — Yargıtay 3. Hukuk Dairesi\n- TBK m. 352\n';
    const d = (await (
      await req('/api/belgeler', json('POST', { baslik: 'x', markdown }))
    ).json()) as {
      belge: { content: { content: { type: string; content?: unknown[] }[] }[] };
    };
    const nodes = d.belge.content.map((s) => s.content[0]);
    expect(nodes.map((n) => n?.type)).toEqual(['paragraph', 'heading', 'bulletList']);
    expect(nodes[2]?.content).toHaveLength(2);
  });

  it('boş dilekçe ve başlık değişikliği; eski sürümle kayıt çakışma verir', async () => {
    const { req, json } = setup();
    const d = (await (await req('/api/belgeler', json('POST', {}))).json()) as {
      id: string;
      baslik: string;
      rev: number;
      belge: unknown;
    };
    expect(d.baslik).toBe(DEFAULT_TITLE);
    const ok = await req(`/api/belgeler/${d.id}`, json('PUT', { rev: 1, baslik: 'İhtarname' }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ rev: 2, baslik: 'İhtarname' });
    const stale = await req(`/api/belgeler/${d.id}`, json('PUT', { rev: 1, baslik: 'Eski' }));
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: { code: 'DOC_VERSION_CONFLICT', meta: { currentVersion: 2 } },
    });
  });

  it('şemaya uymayan belge reddedilir, kayıt değişmez', async () => {
    const { req, json } = setup();
    const d = (await (await req('/api/belgeler', json('POST', { markdown: 'Metin' }))).json()) as {
      id: string;
    };
    for (const belge of [
      { type: 'doc', content: [{ type: 'paragraph' }] }, // bölümsüz paragraf
      { type: 'doc', content: [{ type: 'section', attrs: { role: 'yok' }, content: [] }] },
      { type: 'script', content: [] },
      'merhaba',
    ]) {
      const r = await req(`/api/belgeler/${d.id}`, json('PUT', { rev: 1, belge }));
      expect(r.status).toBe(422);
      expect(((await r.json()) as { error: { code: string } }).error.code).toBe(
        'DOC_SCHEMA_INVALID',
      );
    }
    const again = (await (await req(`/api/belgeler/${d.id}`)).json()) as { rev: number };
    expect(again.rev).toBe(1);
  });

  it('bilinmeyen ve bozuk kimlik 404, silme çalışır', async () => {
    const { req, json } = setup();
    expect((await req(`/api/belgeler/${crypto.randomUUID()}`)).status).toBe(404);
    expect((await req('/api/belgeler/../ayarlar')).status).toBe(404);
    const d = (await (await req('/api/belgeler', json('POST', {}))).json()) as { id: string };
    expect((await req(`/api/belgeler/${d.id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await req(`/api/belgeler/${d.id}`, { method: 'DELETE' })).status).toBe(404);
  });

  it('başka siteden yazma reddedilir', async () => {
    const { req, json } = setup();
    const r = await req(
      '/api/belgeler',
      json('POST', {}, { origin: 'https://kotu.example', 'sec-fetch-site': 'cross-site' }),
    );
    expect(r.status).toBe(403);
  });

  it('çok büyük gövde (Content-Length olmadan da) reddedilir', async () => {
    const { req } = setup();
    const big = JSON.stringify({ markdown: 'a'.repeat(1_100_000) });
    const r = await req('/api/belgeler', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: new Blob([big]).stream(),
      duplex: 'half',
    } as RequestInit);
    expect(r.status).toBe(422);
    expect(await r.json()).toMatchObject({
      error: { code: 'VALIDATION_FAILED', fields: [{ path: 'body', issue: 'too_long' }] },
    });
  });

  it('Word çıktısı: geçerli DOCX, metin ve kalın işaret taşır, Türkçe dosya adı', async () => {
    const { req, json } = setup();
    const d = (await (await req('/api/belgeler', json('POST', { markdown: TASLAK }))).json()) as {
      id: string;
    };
    const res = await req(`/api/belgeler/${d.id}/word`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('wordprocessingml');
    expect(res.headers.get('content-disposition')).toContain(
      encodeURIComponent('Kira Tespit Davası Dilekçesi.docx'),
    );
    const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(zip).sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'word/document.xml',
    ]);
    const xml = new TextDecoder().decode(zip['word/document.xml']);
    expect(xml).toContain('hak ve nakesafet');
    expect(xml).toContain('<w:b/>');
    expect(xml).toContain('<w:highlight w:val="yellow"/>'); // [[Doldurulacak]] işareti
    expect(xml).toContain('1. ');
  });
});

describe('arayüz istemcisi ile sunucu sözleşmesi', () => {
  it('oluştur, yükle, kaydet (başlık + belge), listele, Word adresi, çakışma, sil', async () => {
    const { req } = setup();
    const api = createApi(async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('sec-fetch-site', 'same-origin');
      return req(String(input), { ...init, headers });
    });
    const created = await api.createDocument({
      baslik: 'İhtarname',
      markdown: 'Birinci paragraf.',
    });
    expect(created).toMatchObject({ baslik: 'İhtarname', rev: 1 });
    const loaded = await api.loadDocument(created.id);
    const belge = {
      ...loaded.belge,
      content: [
        ...(loaded.belge.content ?? []),
        {
          type: 'section',
          attrs: { blockId: 'b-2KNC00', role: 'freeSection', rev: 0 },
          content: [
            {
              type: 'paragraph',
              attrs: { align: 'right' },
              content: [{ type: 'text', text: 'Saygılarımla.' }],
            },
          ],
        },
      ],
    };
    const saved = await api.saveDocument(created.id, { rev: 1, baslik: 'Son ihtar', belge });
    expect(saved).toMatchObject({ rev: 2, baslik: 'Son ihtar' });
    const again = await api.loadDocument(created.id);
    expect(JSON.stringify(again.belge)).toContain('Saygılarımla.');
    expect((await api.listDocuments()).map((d) => d.baslik)).toEqual(['Son ihtar']);
    const word = await req(wordUrl(created.id));
    expect(word.status).toBe(200);
    await expect(api.saveDocument(created.id, { rev: 1, baslik: 'x' })).rejects.toMatchObject({
      code: 'DOC_VERSION_CONFLICT',
    });
    await api.deleteDocument(created.id);
    await expect(api.loadDocument(created.id)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('veri dosyası göçü', () => {
  it('sürüm 5: dilekçe, karar arşivi ve dava klasörü tabloları var', () => {
    const store = Store.open(':memory:');
    const v = store.db.prepare('PRAGMA user_version').get() as { user_version: number };
    expect(v.user_version).toBe(5);
    expect(new DecisionArchive(store).count()).toBe(0);
    const docs = new DocumentStore(store);
    expect(docs.list()).toEqual([]);
  });
});
