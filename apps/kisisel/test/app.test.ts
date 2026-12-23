// Kişisel uygulama sunucusu: yerel erişim kapıları (Host, Origin), anahtar ayarı (anahtar asla geri
// dönmez), sohbet uçları (mock sağlayıcıyla uçtan uca tur, SQLite'ta kalıcılık), süreç içi yargi-mcp
// bağlantısı ve statik arayüz sunumu. Veri sentetiktir.
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SourceBackend } from '@eda/ai';
import { createLogger } from '@eda/observability/logger';
import { afterEach, describe, expect, it } from 'vitest';
import { createKisiselApp } from '../src/app.ts';
import { defaultDataDir, loadConfig } from '../src/config/index.ts';
import { createChatDeps, inProcessMcp } from '../src/deps.ts';
import { type KeyVerifier, Settings } from '../src/settings.ts';
import { DB_FILE, Store } from '../src/store.ts';

const PORT = 8790;
const BASE = `http://localhost:${PORT}`;
const ORIGIN = { origin: BASE };
const KEY = `sk-ant-api03-${'x'.repeat(40)}`;
const logger = createLogger({ service: 'test', destination: { write: () => undefined } });

const backend: SourceBackend = {
  searchDecisions: async () => ({
    results: [
      {
        source: 'bedesten',
        document_id: '1000001',
        court_type: 'yargitay',
        court: 'Yargıtay',
        chamber: '3. Hukuk Dairesi',
        esas_no: '2024/100',
        karar_no: '2025/200',
        decision_date: '2025-01-02',
        title: 't',
        snippet: null,
        url: 'https://mevzuat.adalet.gov.tr/ictihat/1000001',
        retrieved_at: '2026-10-10',
      },
    ],
    hasMore: false,
    stale: false,
  }),
  getDecision: async () => {
    throw new Error('ağ yok');
  },
  searchLegislation: async () => ({ results: [] }),
  getLegislationArticles: async () => ({
    law_no: '6098',
    law_name: 'Türk Borçlar Kanunu',
    url: 'https://www.mevzuat.gov.tr/MevzuatMetin/1.5.6098.pdf',
    retrieved_at: '2026-10-10',
    last_amended_at: null,
    articles: [{ article_no: '352', heading: null, markdown: 'Kiracı…', repealed: false }],
  }),
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(
  opts: { mock?: boolean; verify?: KeyVerifier; uiDir?: string | null; dataDir?: string } = {},
) {
  const store = Store.open(opts.dataDir ?? ':memory:');
  const settings = new Settings(store);
  const uuid = () => crypto.randomUUID();
  const chat = createChatDeps({
    store,
    settings,
    logger,
    backend,
    uuid,
    ...(opts.mock === false
      ? {}
      : { gateEnv: { edaEnv: 'test', mockLlm: true, devRealLlm: null } }),
  });
  const app = createKisiselApp({
    port: PORT,
    chat,
    settings,
    verifyKey: opts.verify ?? (async () => 'ok'),
    logger,
    version: '0.0.0-test',
    uiDir: opts.uiDir ?? null,
    uuid,
  });
  const req = (path: string, init: RequestInit = {}) => app.request(`${BASE}${path}`, init);
  return { app, store, settings, chat, req };
}

function turnBody(text: string) {
  return JSON.stringify({
    trigger: 'submit-message',
    message: { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }] },
    regenerateMessageId: null,
    alias: 'edai-flash',
    mode: 'chat',
    scope: { sources: [], chamber: null, dateFrom: null, dateTo: null },
    attachments: [],
    mentions: [],
    documentId: null,
    documentBaseVersion: null,
    liveSearch: false,
  });
}

const json = { ...ORIGIN, 'content-type': 'application/json' };

describe('yerel erişim kapıları', () => {
  it('yabancı Host 421 (DNS yeniden bağlama); 127.0.0.1 ve localhost kabul', async () => {
    const { app } = setup();
    expect((await app.request('http://evil.example/api/durum')).status).toBe(421);
    expect((await app.request(`http://evil.example:${PORT}/api/durum`)).status).toBe(421);
    expect((await app.request(`http://localhost:${PORT + 1}/api/durum`)).status).toBe(421);
    expect((await app.request(`http://127.0.0.1:${PORT}/api/durum`)).status).toBe(200);
    expect((await app.request(`${BASE}/api/durum`)).status).toBe(200);
  });

  it('durum değiştiren istek Origin olmadan veya yabancı Origin ile 403', async () => {
    const { req } = setup();
    expect((await req('/api/sohbetler', { method: 'POST' })).status).toBe(403);
    const r = await req('/api/sohbetler', {
      method: 'POST',
      headers: { origin: 'https://kotu.example' },
    });
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe('AUTH_FORBIDDEN');
    expect((await req('/api/sohbetler', { method: 'POST', headers: ORIGIN })).status).toBe(201);
  });

  it('güvenlik başlıkları her yanıtta', async () => {
    const r = await setup().req('/api/durum');
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
  });
});

describe('API anahtarı', () => {
  it('biçim, doğrulama ve kayıt; anahtarın kendisi hiçbir yanıtta yok', async () => {
    let verified = 0;
    const { req, settings } = setup({
      verify: async (k) => {
        verified += 1;
        return k.endsWith('bad'.padStart(3, 'x')) ? 'invalid' : 'ok';
      },
    });
    const put = (apiKey: string) =>
      req('/api/ayarlar/anahtar', {
        method: 'PUT',
        headers: json,
        body: JSON.stringify({ apiKey }),
      });

    const bad = await put('anahtar-degil');
    expect(bad.status).toBe(422);
    expect(await bad.json()).toEqual({ ok: false, neden: 'bicim' });
    expect(verified).toBe(0);

    const invalid = await put(`sk-ant-api03-${'x'.repeat(37)}bad`);
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toEqual({ ok: false, neden: 'gecersiz' });
    expect(settings.apiKey()).toBeNull();

    const ok = await put(KEY);
    const okText = await ok.text();
    expect(ok.status).toBe(200);
    expect(okText).not.toContain(KEY);
    expect(JSON.parse(okText)).toMatchObject({
      ok: true,
      dogrulandi: true,
      anahtar: { configured: true, last4: 'xxxx' },
    });
    const status = await (await req('/api/durum')).text();
    expect(status).not.toContain(KEY);
    expect(JSON.parse(status).anahtar).toEqual({ configured: true, last4: 'xxxx' });

    const del = await req('/api/ayarlar/anahtar', { method: 'DELETE', headers: ORIGIN });
    expect((await del.json()) as unknown).toMatchObject({
      anahtar: { configured: false, last4: null },
    });
    expect(settings.apiKey()).toBeNull();
  });

  it('sağlayıcıya ulaşılamazsa (çevrimdışı) anahtar kaydedilir, doğrulanmadı olarak işaretlenir', async () => {
    const { req, settings } = setup({ verify: async () => 'unreachable' });
    const r = await req('/api/ayarlar/anahtar', {
      method: 'PUT',
      headers: json,
      body: JSON.stringify({ apiKey: KEY }),
    });
    expect(await r.json()).toMatchObject({ ok: true, dogrulandi: false });
    expect(settings.apiKey()).toBe(KEY);
  });

  it('bozuk gövde 422 VALIDATION_FAILED (hata kataloğu)', async () => {
    const r = await setup().req('/api/ayarlar/anahtar', {
      method: 'PUT',
      headers: json,
      body: '{',
    });
    expect(r.status).toBe(422);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');
  });
});

describe('sohbet', () => {
  it('oluştur, tur akışı, listede görünür, yeniden açılır, silinir', async () => {
    const { req } = setup();
    const { id } = (await (
      await req('/api/sohbetler', { method: 'POST', headers: ORIGIN })
    ).json()) as {
      id: string;
    };
    expect((await (await req('/api/sohbetler')).json()) as unknown).toEqual({ items: [] });
    const res = await req(`/api/sohbetler/${id}/mesajlar`, {
      method: 'POST',
      headers: json,
      body: turnBody('/senaryo chat_tool_search Tahliye taahhüdü ne zaman geçerli?'),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1');
    const stream = await res.text();
    expect(stream).toContain('"type":"finish"');
    expect(stream).toContain('data-sources');

    const list = (await (await req('/api/sohbetler')).json()) as { items: { id: string }[] };
    expect(list.items.map((i) => i.id)).toEqual([id]);
    const conv = (await (await req(`/api/sohbetler/${id}`)).json()) as {
      messages: { role: string }[];
      sources: { ref: string }[];
    };
    expect(conv.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(conv.sources.length).toBeGreaterThan(0);

    expect((await req(`/api/sohbetler/${id}`, { method: 'DELETE', headers: ORIGIN })).status).toBe(
      204,
    );
    expect((await req(`/api/sohbetler/${id}`)).status).toBe(404);
  });

  it('anahtar yokken gerçek sağlayıcıyla tur başlamaz (AI_POLICY_NO_PROVIDER)', async () => {
    const { req } = setup({ mock: false });
    const { id } = (await (
      await req('/api/sohbetler', { method: 'POST', headers: ORIGIN })
    ).json()) as {
      id: string;
    };
    const r = await req(`/api/sohbetler/${id}/mesajlar`, {
      method: 'POST',
      headers: json,
      body: turnBody('Kira artışı ne kadar olabilir?'),
    });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe(
      'AI_POLICY_NO_PROVIDER',
    );
  });

  it('geçersiz kimlik ve bilinmeyen sohbet 404; bilinmeyen API yolu 404', async () => {
    const { req } = setup();
    expect((await req('/api/sohbetler/abc')).status).toBe(404);
    expect((await req(`/api/sohbetler/${crypto.randomUUID()}`)).status).toBe(404);
    expect((await req('/api/yok')).status).toBe(404);
  });
});

describe('yerel depo', () => {
  it('veri klasörü 0700, dosya 0600; yeniden açılışta sohbet ve ayarlar korunur', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eda-kisisel-'));
    dirs.push(dir);
    const data = join(dir, 'veri');
    const first = setup({ dataDir: data });
    first.settings.setApiKey(KEY);
    const key1 = Buffer.from(first.settings.pseudonymKey()).toString('hex');
    const { id } = (await (
      await first.req('/api/sohbetler', { method: 'POST', headers: ORIGIN })
    ).json()) as {
      id: string;
    };
    await (
      await first.req(`/api/sohbetler/${id}/mesajlar`, {
        method: 'POST',
        headers: json,
        body: turnBody('/senaryo chat_tool_search Tahliye taahhüdü?'),
      })
    ).text();
    first.store.close();
    expect(statSync(data).mode & 0o777).toBe(0o700);
    expect(statSync(join(data, DB_FILE)).mode & 0o777).toBe(0o600);

    const second = setup({ dataDir: data });
    expect(second.settings.apiKey()).toBe(KEY);
    expect(Buffer.from(second.settings.pseudonymKey()).toString('hex')).toBe(key1);
    const conv = (await (await second.req(`/api/sohbetler/${id}`)).json()) as {
      messages: unknown[];
    };
    expect(conv.messages).toHaveLength(2);
    second.store.close();
  });

  it('daha yeni sürümün dosyası açılmaz', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eda-kisisel-'));
    dirs.push(dir);
    const s = Store.open(dir);
    s.db.exec('PRAGMA user_version = 99');
    s.close();
    expect(() => Store.open(dir)).toThrow(/daha yeni/);
  });
});

describe('yapılandırma', () => {
  it('varsayılan veri klasörü işletim sistemine göre; port doğrulanır', () => {
    expect(defaultDataDir({ APPDATA: 'C:\\U\\AppData\\Roaming' }, 'win32')).toContain('EDA Hukuk');
    expect(defaultDataDir({ XDG_DATA_HOME: '/x' }, 'linux')).toBe('/x/eda-hukuk');
    expect(loadConfig({ EDA_DATA_DIR: '/d' })).toEqual({
      dataDir: '/d',
      port: 8790,
      openBrowser: true,
    });
    expect(loadConfig({ EDA_DATA_DIR: '/d', EDA_PORT: '9000', EDA_NO_BROWSER: '1' })).toEqual({
      dataDir: '/d',
      port: 9000,
      openBrowser: false,
    });
    expect(() => loadConfig({ EDA_PORT: '80' })).toThrow();
    expect(() => loadConfig({ EDA_PORT: 'abc' })).toThrow();
  });
});

describe('süreç içi resmî kaynak bağlantısı', () => {
  it('yargi-mcp araç listesi ağa çıkmadan alınır', async () => {
    const client = await inProcessMcp(logger)();
    expect(await client.listToolNames()).toEqual([
      'search_decisions',
      'get_decision',
      'search_legislation_live',
      'get_legislation_live',
      'source_status',
    ]);
    await client.close();
  });
});

describe('arayüz sunumu', () => {
  it('statik dosya, tek sayfa geri dönüşü ve klasör dışına çıkış engeli', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eda-ui-'));
    dirs.push(root);
    const dir = join(root, 'ui');
    mkdirSync(join(dir, '_next'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<html>ana</html>');
    writeFileSync(join(dir, '_next', 'a.js'), 'console.log(1)');
    writeFileSync(join(dir, 'ayarlar.html'), '<html>ayarlar</html>');
    writeFileSync(join(root, 'gizli.txt'), 'gizli');
    const { req } = setup({ uiDir: dir });
    const home = await req('/');
    expect(await home.text()).toBe('<html>ana</html>');
    expect(home.headers.get('content-type')).toContain('text/html');
    expect(await (await req('/ayarlar')).text()).toBe('<html>ayarlar</html>');
    const js = await req('/_next/a.js');
    expect(js.headers.get('cache-control')).toContain('immutable');
    expect(await (await req('/bilinmeyen/yol')).text()).toBe('<html>ana</html>');
    expect(await (await req('/..%2Fgizli.txt')).text()).toBe('<html>ana</html>');
  });
});
