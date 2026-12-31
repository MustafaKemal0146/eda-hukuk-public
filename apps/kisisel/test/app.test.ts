// Kişisel uygulama sunucusu: yerel erişim kapıları (Host, Origin), anahtar ayarı (anahtar asla geri
// dönmez), sohbet uçları (mock sağlayıcıyla uçtan uca tur, SQLite'ta kalıcılık), süreç içi yargi-mcp
// bağlantısı ve statik arayüz sunumu. Veri sentetiktir.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type SourceBackend, SourceError } from '@eda/ai';
import { LiveQuota } from '@eda/assistant/research/search-store';
import { CONFIG_DEFAULTS } from '@eda/contracts/config/defaults';
import { createLogger } from '@eda/observability/logger';
import { strToU8 } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { createKisiselApp } from '../src/app.ts';
import { DecisionArchive } from '../src/archive.ts';
import { Backup } from '../src/backup.ts';
import { CaseStore } from '../src/cases.ts';
import { defaultDataDir, loadConfig } from '../src/config/index.ts';
import { inlineScriptHashes } from '../src/csp.ts';
import { createChatDeps, inProcessMcp, PERSONAL_LIMITS } from '../src/deps.ts';
import { DocumentStore } from '../src/documents.ts';
import { FileStore } from '../src/files.ts';
import { type KeyVerifier, Settings } from '../src/settings.ts';
import { DB_FILE, Store } from '../src/store.ts';
import { ApiError, createApi } from '../ui/src/lib/api.ts';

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
  opts: {
    mock?: boolean;
    verify?: KeyVerifier;
    uiDir?: string | null;
    dataDir?: string;
    backend?: SourceBackend;
  } = {},
) {
  const store = Store.open(opts.dataDir ?? ':memory:');
  const settings = new Settings(store);
  const uuid = () => crypto.randomUUID();
  const files = new FileStore(store);
  const documents = new DocumentStore(store);
  const backup = new Backup(store, opts.dataDir ?? '/yok');
  const cases = new CaseStore(store);
  const chat = createChatDeps({
    store,
    settings,
    logger,
    backend: opts.backend ?? backend,
    attachments: files,
    dictionary: cases.dictionary(),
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
    dataDir: opts.dataDir ?? '/yok',
    files,
    documents,
    backup,
    archive: new DecisionArchive(store),
    cases,
    udf: {
      status: async () => ({ durum: 'python_yok', bulunan: null }),
      setup: async () => ({ durum: 'python_yok', bulunan: null }),
      render: async () => new Uint8Array(),
    },

    ocr: { recognize: async () => 'Kiracı 31.12.2027 tarihinde boşaltmayı üstlenir.' },
    uiDir: opts.uiDir ?? null,
    uuid,
  });
  const req = (path: string, init: RequestInit = {}) => app.request(`${BASE}${path}`, init);
  return { app, store, settings, chat, files, req };
}

function turnBody(text: string, attachments: string[] = []) {
  return JSON.stringify({
    trigger: 'submit-message',
    message: { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }] },
    regenerateMessageId: null,
    alias: 'edai-flash',
    mode: 'chat',
    scope: { sources: [], chamber: null, dateFrom: null, dateTo: null },
    attachments,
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

  it('başka siteden gelen durum değiştiren istek 403 (Origin veya Sec-Fetch-Site)', async () => {
    const { req } = setup();
    const post = (headers: Record<string, string>) =>
      req('/api/sohbetler', { method: 'POST', headers });
    const r = await post({ origin: 'https://kotu.example' });
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe('AUTH_FORBIDDEN');
    expect((await post({ origin: 'null' })).status).toBe(403);
    expect((await post({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post({ 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await post({ ...ORIGIN, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    // Aynı kökenli tarayıcı isteği: Chromium PUT/DELETE'te Origin yazmayabilir, Sec-Fetch-Site yazar.
    expect((await post({ 'sec-fetch-site': 'same-origin' })).status).toBe(201);
    expect((await post(ORIGIN)).status).toBe(201);
    // Tarayıcı dışı yerel istemci (curl, MCP): köken başlığı yok.
    expect((await post({})).status).toBe(201);
  });

  it('güvenlik başlıkları her yanıtta', async () => {
    const r = await setup().req('/api/durum');
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    // no-referrer tarayıcıda aynı kökenli isteklere `Origin: null` yazdırır (Origin denetimi kırılır).
    expect(r.headers.get('referrer-policy')).toBe('same-origin');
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
    const base = loadConfig({ EDA_DATA_DIR: '/d' });
    expect(base).toMatchObject({ dataDir: '/d', port: 8790, openBrowser: true });
    // UYAP çıktısı: belge motoru ve betikler depodaki yerlerinden; Python seçilmemişse PATH'te aranır.
    expect(base.udf.python).toBeNull();
    expect(base.udf.engineSrc).toBe(join(import.meta.dirname, '../../../services/doc-engine/src'));
    for (const p of [base.udf.engineSrc, base.udf.runner, base.udf.requirements]) {
      expect(statSync(p).isFile() || statSync(p).isDirectory()).toBe(true);
    }
    expect(
      loadConfig({ EDA_DATA_DIR: '/d', EDA_PORT: '9000', EDA_NO_BROWSER: '1', EDA_PYTHON: '/py' }),
    ).toMatchObject({ dataDir: '/d', port: 9000, openBrowser: false, udf: { python: '/py' } });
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
    // Klasör sondaki ayırıcıyla da verilebilir (main.ts `…/out/` verir).
    const { req } = setup({ uiDir: `${dir}/` });
    const home = await req('/');
    expect(await home.text()).toBe('<html>ana</html>');
    expect(home.headers.get('content-type')).toContain('text/html');
    expect(await (await req('/ayarlar')).text()).toBe('<html>ayarlar</html>');
    const js = await req('/_next/a.js');
    expect(js.headers.get('cache-control')).toContain('immutable');
    expect(js.headers.get('content-type')).toContain('text/javascript');
    expect(await js.text()).toBe('console.log(1)');
    expect(await (await req('/bilinmeyen/yol')).text()).toBe('<html>ana</html>');
    expect(await (await req('/..%2Fgizli.txt')).text()).toBe('<html>ana</html>');
  });

  it('CSP: HTML satır içi betiklerin özetini taşır, diğer yanıtlar katı politika alır', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eda-ui-'));
    dirs.push(root);
    const html =
      '<html><script src="/_next/x.js"></script><script>self.__next_f.push([1])</script></html>';
    writeFileSync(join(root, 'index.html'), html);
    const { req } = setup({ uiDir: root });
    const csp = (await req('/')).headers.get('content-security-policy') ?? '';
    const hash = createHash('sha256').update('self.__next_f.push([1])').digest('base64');
    expect(csp).toContain(`script-src 'self' 'sha256-${hash}'`);
    expect(csp.split(';')[0]).not.toContain('unsafe-inline');
    const api = (await req('/api/durum')).headers.get('content-security-policy') ?? '';
    expect(api.split(';')[0]).toBe("script-src 'self'");
    expect(inlineScriptHashes('<script src="a.js"></script><script></script>')).toEqual([]);
  });

  it('sohbet motoru kişisel profille kurulur (yalnız karar ve mevzuat araçları)', () => {
    expect(setup().chat.profile).toBe('personal');
  });

  it('arayüz istemcisi sunucu sözleşmesiyle uyumlu (aynı kökenli tarayıcı isteği gibi)', async () => {
    const { req } = setup();
    const api = createApi(async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('sec-fetch-site', 'same-origin');
      return req(String(input), { ...init, headers });
    });
    const d0 = await api.durum();
    expect(d0.anahtar.configured).toBe(false);
    expect(d0.veriKlasoru).toBe('/yok');
    expect(await api.saveKey('yanlis')).toEqual({ ok: false, neden: 'bicim' });
    expect(await api.saveKey(KEY)).toEqual({ ok: true, dogrulandi: true });
    expect((await api.durum()).anahtar).toEqual({ configured: true, last4: KEY.slice(-4) });
    const { id } = await api.createConversation();
    expect((await api.loadConversation(id)).messages).toEqual([]);
    expect(await api.listConversations()).toEqual([]);
    await api.stopTurn(id, crypto.randomUUID());
    await api.deleteConversation(id);
    const err = await api.loadConversation(id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(404);
    await api.removeKey();
    expect((await api.durum()).anahtar.configured).toBe(false);
  });
});

describe('ekler', () => {
  const png = readFileSync(join(import.meta.dirname, 'fixtures', 'ocr-ornek.png'));
  const upload = (req: ReturnType<typeof setup>['req'], bytes: Uint8Array, name: string) => {
    const form = new FormData();
    form.set('dosya', new File([bytes], name));
    return req('/api/ekler', { method: 'POST', headers: ORIGIN, body: form });
  };

  it('resim yüklenir (OCR), ilk turda sohbete bağlanır, başka sohbette kullanılamaz', async () => {
    const { req, store } = setup();
    const up = await upload(req, png, 'C:\\Belgeler\\taahhut.png');
    expect(up.status).toBe(201);
    const file = (await up.json()) as { id: string; name: string; ocr: boolean; fileType: string };
    expect(file).toMatchObject({ name: 'taahhut.png', ocr: true, fileType: 'png' });

    const newConv = async () =>
      (
        (await (await req('/api/sohbetler', { method: 'POST', headers: ORIGIN })).json()) as {
          id: string;
        }
      ).id;
    const id = await newConv();
    const r = await req(`/api/sohbetler/${id}/mesajlar`, {
      method: 'POST',
      headers: json,
      body: turnBody('Bu taahhüt geçerli mi?', [file.id]),
    });
    expect(r.status).toBe(200);
    await r.text();
    const conv = (await (await req(`/api/sohbetler/${id}`)).json()) as {
      messages: { role: string; parts: { type: string; filename?: string; url?: string }[] }[];
    };
    const filePart = conv.messages[0]?.parts.find((p) => p.type === 'file');
    expect(filePart).toMatchObject({ filename: 'taahhut.png', url: `eda-file:${file.id}` });

    // Bağlı ek silinemez; başka sohbette kullanılamaz.
    expect((await req(`/api/ekler/${file.id}`, { method: 'DELETE', headers: ORIGIN })).status).toBe(
      404,
    );
    const other = await newConv();
    const denied = await req(`/api/sohbetler/${other}/mesajlar`, {
      method: 'POST',
      headers: json,
      body: turnBody('Bunu da oku', [file.id]),
    });
    expect(denied.status).toBe(404);
    expect(((await denied.json()) as { error: { code: string } }).error.code).toBe(
      'FILE_NOT_FOUND',
    );

    // Sohbet silinince ekleri de silinir.
    await req(`/api/sohbetler/${id}`, { method: 'DELETE', headers: ORIGIN });
    const left = store.db.prepare('SELECT COUNT(*) AS n FROM files').get() as { n: number };
    expect(Number(left.n)).toBe(0);
  });

  it('bağlanmamış ek silinir; tür, boyut ve metinsiz dosya açık hata', async () => {
    const { req } = setup();
    const up = (await (await upload(req, strToU8('Kira sözleşmesi metni'), 'not.txt')).json()) as {
      id: string;
    };
    expect((await req(`/api/ekler/${up.id}`, { method: 'DELETE', headers: ORIGIN })).status).toBe(
      204,
    );

    const exe = await upload(req, strToU8('MZ ikili'), 'kotu.exe');
    expect(exe.status).toBe(415);
    const body = (await exe.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('FILE_TYPE_NOT_ALLOWED');
    expect(body.error.message).toContain('PDF, Word');

    const big = await upload(req, new Uint8Array(26 * 1024 * 1024), 'buyuk.txt');
    expect(big.status).toBe(413);

    const empty = await upload(req, strToU8('   '), 'bos.txt');
    expect(empty.status).toBe(422);

    const missing = await req('/api/ekler', {
      method: 'POST',
      headers: ORIGIN,
      body: new FormData(),
    });
    expect(missing.status).toBe(422);
    // Başka siteden yükleme de reddedilir.
    const form = new FormData();
    form.set('dosya', new File([strToU8('x y z')], 'a.txt'));
    const cross = await req('/api/ekler', {
      method: 'POST',
      headers: { origin: 'https://kotu.example' },
      body: form,
    });
    expect(cross.status).toBe(403);
  });

  it('bir günden eski bağlanmamış ekler temizlenir', async () => {
    const store = Store.open(':memory:');
    let now = 1_000_000_000_000;
    const files = new FileStore(store, () => now);
    files.add(crypto.randomUUID(), 'a.txt', 3, {
      fileType: 'txt',
      mimeType: 'text/plain',
      text: 'abc',
      pageCount: null,
      pageOffsets: [0],
      ocr: false,
    });
    now += 2 * 86_400_000;
    expect(files.pruneUnbound()).toBe(1);
  });
});

describe('kişisel sınırlar (tek kullanıcı)', () => {
  it('sohbet turu ve arama kotası kurumsaldan geniş; resmî portal kovası değişmedi', () => {
    expect(PERSONAL_LIMITS.turn.liveSearches).toBeGreaterThan(
      CONFIG_DEFAULTS['sources.turnMaxLiveSearches'],
    );
    expect(PERSONAL_LIMITS.turn.liveFetches).toBeGreaterThan(
      CONFIG_DEFAULTS['sources.turnMaxLiveFetches'],
    );
    expect(PERSONAL_LIMITS.livePerMin).toBeGreaterThan(CONFIG_DEFAULTS['sources.userLivePerMin']);
    // Site koruması: Bedesten kovası 3,5 sn'de bir istek; kişisel kota kovanın dakikalık kapasitesini aşmaz.
    const interval = CONFIG_DEFAULTS['sources.bedesten.tokenIntervalMs'];
    expect(interval).toBe(3500);
    expect(PERSONAL_LIMITS.livePerMin).toBeLessThanOrEqual(Math.floor(60_000 / interval));
    expect(setup().chat.liveLimits).toEqual(PERSONAL_LIMITS.turn);
  });

  it('Karar Arşivi kotası: dakikada 10 canlı arama, 11. bekletilir', () => {
    const quota = new LiveQuota(PERSONAL_LIMITS.livePerMin);
    let ok = 0;
    for (let i = 0; i < 11; i += 1) if (quota.take(1_000 + i).ok) ok += 1;
    expect(ok).toBe(10);
    expect(quota.take(61_001).ok).toBe(true);
  });
});

describe('karar arşivi uçları', () => {
  type Karar = { arsivde: boolean; karar: { sections: { markdown: string | null }[] } };
  type Liste = { toplam: number; items: { documentId: string }[] };
  const doc = {
    source: 'bedesten' as const,
    document_id: '1000009',
    court_type: 'yargitay' as const,
    court: 'Yargıtay',
    chamber: '3. Hukuk Dairesi',
    esas_no: '2024/100',
    karar_no: '2025/200',
    decision_date: '2025-01-02' as const,
    title: 'Yargıtay 3. HD',
    snippet: null,
    url: 'https://mevzuat.adalet.gov.tr/ictihat/1000009',
    retrieved_at: '2026-12-31' as const,
    text_status: 'ok' as const,
    total_sections: 1,
    sections: [{ no: 1, role: 'gerekce', chars: 20, markdown: 'Tahliye taahhüdü geçerlidir.' }],
  };

  it('arşivde olmayan karar bir kez getirilir, arşive yazılır, sonra aranır ve silinir', async () => {
    let live = 0;
    const { req } = setup({
      backend: {
        ...backend,
        getDecision: async () => {
          live += 1;
          return doc;
        },
      },
    });
    const first = (await (await req('/api/kararlar/bedesten/1000009')).json()) as Karar;
    expect(first.arsivde).toBe(true);
    expect(first.karar.sections[0]?.markdown).toBe('Tahliye taahhüdü geçerlidir.');
    const again = (await (await req('/api/kararlar/bedesten/1000009')).json()) as Karar;
    expect(again.arsivde).toBe(true);
    expect(live).toBe(1);
    const found = (await (await req('/api/kararlar?q=tahliye')).json()) as Liste;
    expect(found.toplam).toBe(1);
    expect(found.items[0]?.documentId).toBe('1000009');
    expect(
      (await req('/api/kararlar/bedesten/1000009', { method: 'DELETE', headers: ORIGIN })).status,
    ).toBe(204);
    expect(((await (await req('/api/kararlar?q=tahliye')).json()) as Liste).toplam).toBe(0);
  });

  it('gönder öncesi kontrol: künye arşivle, alıntı karar metniyle, kalan etiketler', async () => {
    const { req } = setup({ backend: { ...backend, getDecision: async () => doc } });
    await req('/api/kararlar/bedesten/1000009');
    const md = [
      '# İtiraz dilekçesi',
      'Yargıtay 3. HD E. 2024/100 K. 2025/200 sayılı kararında "Tahliye taahhüdü geçerlidir." denilmiştir.',
      'Yargıtay 3. HD E. 2024/100 K. 2025/999 kararı ve davacı [KISI_AB2C].',
    ].join('\n\n');
    const created = (await (
      await req('/api/belgeler', {
        method: 'POST',
        headers: json,
        body: JSON.stringify({ markdown: md }),
      })
    ).json()) as { id: string };
    const r = await req(`/api/belgeler/${created.id}/kontrol`);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { sorun: number; maddeler: { tur: string; durum?: string }[] };
    expect(body.sorun).toBe(2);
    expect(body.maddeler.map((m) => `${m.tur}:${m.durum ?? ''}`)).toEqual([
      'maske:',
      'kunye:farkli',
      'kunye:arsivde',
    ]); // 40 karakterden kısa tırnak içi ifade alıntı sayılmaz
    expect((await req('/api/belgeler/00000000-0000-4000-8000-000000000000/kontrol')).status).toBe(
      404,
    );
  });

  it('geçersiz kaynak veya kimlik 404; portal hatası kaynak hatası olarak döner', async () => {
    const { req } = setup();
    expect((await req('/api/kararlar/baska/1')).status).toBe(404);
    expect((await req('/api/kararlar/bedesten/..%2F..%2Fetc')).status).toBe(404);
    const r = await req('/api/kararlar/bedesten/1000001');
    expect(r.status).toBe(500);
    const { req: req2 } = setup({
      backend: {
        ...backend,
        getDecision: async () => {
          throw new SourceError('SOURCE_DOCUMENT_NOT_FOUND');
        },
      },
    });
    const nf = await req2('/api/kararlar/bedesten/1000001');
    expect(nf.status).toBe(404);
    expect(((await nf.json()) as { error: { code: string } }).error.code).toBe(
      'SOURCE_DOCUMENT_NOT_FOUND',
    );
  });
});

describe('dava klasörü uçları', () => {
  type Dosya = {
    id: string;
    taraflar: { id: string }[];
    sohbetler: { id: string }[];
    yakinTarih: unknown;
  };
  const post = (
    req: (p: string, i?: RequestInit) => Response | Promise<Response>,
    path: string,
    body: unknown,
  ) => Promise.resolve(req(path, { method: 'POST', headers: json, body: JSON.stringify(body) }));

  it('dosya, taraf (çatışma uyarısıyla), tarih ve dosyaya bağlı sohbet', async () => {
    const { req } = setup();
    const a = (await (
      await post(req, '/api/dosyalar', { baslik: 'Alacak', esasNo: '2026/9' })
    ).json()) as Dosya;
    const p1 = await post(req, `/api/dosyalar/${a.id}/taraflar`, {
      rol: 'muvekkil',
      tur: 'kisi',
      ad: 'Ayşe Işık',
    });
    expect(p1.status).toBe(201);
    expect(((await p1.json()) as { catismalar: unknown[] }).catismalar).toEqual([]);
    const b = (await (await post(req, '/api/dosyalar', { baslik: 'Kira' })).json()) as Dosya;
    const p2 = (await (
      await post(req, `/api/dosyalar/${b.id}/taraflar`, {
        rol: 'karsi',
        tur: 'kisi',
        ad: 'AYŞE IŞIK',
      })
    ).json()) as { catismalar: { caseId: string }[] };
    expect(p2.catismalar.map((c) => c.caseId)).toEqual([a.id]);
    const t = await post(req, `/api/dosyalar/${a.id}/tarihler`, {
      baslik: 'Duruşma',
      tarih: '2027-02-01',
      tur: 'durusma',
    });
    expect(t.status).toBe(201);
    expect(
      (
        await post(req, `/api/dosyalar/${a.id}/tarihler`, {
          baslik: 'x',
          tarih: '1.2.2027',
          tur: 'sure',
        })
      ).status,
    ).toBe(422);
    const conv = (await (await post(req, '/api/sohbetler', { dosyaId: a.id })).json()) as {
      id: string;
    };
    const doc = (await (
      await post(req, '/api/belgeler', { baslik: 'Dava dilekçesi', dosyaId: a.id })
    ).json()) as { id: string };
    const got = (await (await req(`/api/dosyalar/${a.id}`)).json()) as Dosya & {
      dilekceler: { id: string }[];
    };
    expect(got.sohbetler.map((x) => x.id)).toEqual([conv.id]);
    expect(got.dilekceler.map((x) => x.id)).toEqual([doc.id]);
    expect(got.yakinTarih).toEqual({ title: 'Duruşma', date: '2027-02-01', kind: 'durusma' });
    const list = (await (await req('/api/dosyalar')).json()) as { items: { id: string }[] };
    expect(list.items.map((x) => x.id).sort()).toEqual([a.id, b.id].sort());
    expect((await req(`/api/dosyalar/${a.id}`, { method: 'DELETE', headers: ORIGIN })).status).toBe(
      204,
    );
    expect((await req(`/api/sohbetler/${conv.id}`)).status).toBe(200);
  });

  it('yok olan dosyaya sohbet/dilekçe bağlanamaz; geçersiz kimlik 404; boş gövdeyle sohbet açılır', async () => {
    const { req } = setup();
    const ghost = '00000000-0000-4000-8000-000000000999';
    expect((await post(req, '/api/sohbetler', { dosyaId: ghost })).status).toBe(404);
    expect((await post(req, '/api/belgeler', { dosyaId: ghost })).status).toBe(404);
    expect((await req('/api/dosyalar/yok')).status).toBe(404);
    expect((await req('/api/sohbetler', { method: 'POST', headers: ORIGIN })).status).toBe(201);
  });

  it('sohbet turunda taraf adı maskelenir (sözlük kurulumdan gelir)', async () => {
    const maskedCount = async (withParty: boolean) => {
      const { req } = setup();
      if (withParty) {
        const d = (await (await post(req, '/api/dosyalar', { baslik: 'D' })).json()) as Dosya;
        await post(req, `/api/dosyalar/${d.id}/taraflar`, {
          rol: 'muvekkil',
          tur: 'kurum',
          ad: 'Kuzey Rüzgarı Tekstil',
        });
      }
      const { id } = (await (
        await req('/api/sohbetler', { method: 'POST', headers: ORIGIN })
      ).json()) as { id: string };
      const res = await req(`/api/sohbetler/${id}/mesajlar`, {
        method: 'POST',
        headers: json,
        body: turnBody('kuzey rüzgarı tekstil kiracı olarak tahliye taahhüdü verdi, geçerli mi?'),
      });
      const stream = await res.text();
      const m = /"code":"masking_applied"[^}]*"count":(\d+)/.exec(stream);
      return m ? Number(m[1]) : 0;
    };
    expect(await maskedCount(true)).toBeGreaterThan(await maskedCount(false));
  });
});
