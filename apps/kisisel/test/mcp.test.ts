// Kişisel uygulamanın MCP sunucusu: yerel anahtar kapısı (HTTP), anahtar yenileme, 2025 ve 2026
// istemcileri, araçların uygulama servislerine bağlanması (mock sohbet, sahte resmî kaynak), hata
// iletileri ve gerçek süreçle stdio kipi. Veri sentetiktir ("Örnek").
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SourceBackend } from '@eda/ai';
import type { KunyeChecker } from '@eda/assistant/kunye';
import { buildResearchDeps } from '@eda/assistant/research';
import { type LiveSource, LiveSourceError } from '@eda/assistant/research/sources';
import type {
  McpGetDecisionResult,
  McpGetLegislationLiveResult,
  NormalizedDecisionValue,
} from '@eda/contracts/mcp';
import { createLogger } from '@eda/observability/logger';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { ACTOR, createKisiselApp } from '../src/app.ts';
import { DecisionArchive } from '../src/archive.ts';
import { Backup } from '../src/backup.ts';
import { CaseStore } from '../src/cases.ts';
import { createChatDeps } from '../src/deps.ts';
import { DocumentStore } from '../src/documents.ts';
import { FileStore } from '../src/files.ts';
import { bearerMatches, MCP_PATH } from '../src/mcp/route.ts';
import { createEdaMcpHandler } from '../src/mcp/server.ts';
import type { McpToolDeps } from '../src/mcp/tools.ts';
import { Settings } from '../src/settings.ts';
import { Store } from '../src/store.ts';

const PORT = 8790;
const BASE = `http://localhost:${PORT}`;
const TODAY = '2026-10-10';
const logger = createLogger({ service: 'test', destination: { write: () => undefined } });
const uuid = () => crypto.randomUUID();

function hit(n: number): NormalizedDecisionValue {
  return {
    source: 'bedesten',
    document_id: String(1000000 + n),
    court_type: 'yargitay',
    court: 'Yargıtay',
    chamber: '3. Hukuk Dairesi',
    chamber_code: null,
    esas_no: `2024/${n}`,
    karar_no: `2025/${n}`,
    decision_date: '2025-01-02',
    title: `Örnek karar ${n}`,
    snippet: 'Örnek özet',
    url: `https://mevzuat.adalet.gov.tr/ictihat/${1000000 + n}`,
    retrieved_at: TODAY,
    origin: 'live',
    facets: null,
  };
}

const DOC: McpGetDecisionResult = {
  source: 'bedesten',
  document_id: '1000001',
  court_type: 'yargitay',
  court: 'Yargıtay',
  chamber: '3. Hukuk Dairesi',
  chamber_code: 'H3',
  esas_no: '2024/1',
  karar_no: '2025/1',
  decision_date: '2025-01-02',
  title: null,
  url: 'https://mevzuat.adalet.gov.tr/ictihat/1000001',
  retrieved_at: TODAY,
  mime_type: 'text/html',
  text_status: 'ok',
  total_sections: 2,
  total_chars: 40,
  content_sha256: null,
  sections: [
    { no: 1, role: 'kunye', chars: 20, markdown: 'Örnek künye bölümü.' },
    { no: 2, role: 'gerekce', chars: 20, markdown: 'Örnek **gerekçe** bölümü.' },
  ],
  cached: false,
  warnings: [],
};

const LAW: McpGetLegislationLiveResult = {
  law_no: '6098',
  law_type: 'kanun',
  law_name: 'Örnek Borçlar Kanunu',
  mevzuat_ref: '1.5.6098',
  url: 'https://www.mevzuat.gov.tr/mevzuat?MevzuatNo=6098',
  retrieved_at: TODAY,
  last_amended_at: null,
  articles: ['351', '352', '353'].map((no) => ({
    article_no: no,
    heading: `Örnek başlık ${no}`,
    markdown: `(1) Örnek **fıkra** ${no}.`,
    repealed: false,
  })),
  total_chars: 10,
  cached: false,
  warnings: [],
};

function fakeSource(): LiveSource {
  return {
    async searchDecisions(args) {
      if (args.source !== 'bedesten') throw new LiveSourceError('SOURCE_NOT_IN_COVERAGE');
      return {
        source: 'bedesten',
        page: 1,
        page_size: 10,
        total: null,
        has_more: false,
        results: [hit(1), hit(2)],
        status: 'ok',
        cached: false,
        stale_as_of: null,
        warnings: [],
      };
    },
    async getDecision() {
      return DOC;
    },
    async searchLegislation() {
      return {
        page: 1,
        page_size: 5,
        total: 1,
        has_more: false,
        results: [
          {
            source: 'mevzuat',
            law_no: '6098',
            law_type: 'kanun',
            law_name: 'Örnek Borçlar Kanunu',
            mevzuat_ref: '1.5.6098',
            article_no: '352',
            title: 'Örnek Borçlar Kanunu m. 352',
            snippet: 'Örnek madde özeti',
            url: 'https://www.mevzuat.gov.tr/mevzuat?MevzuatNo=6098',
            last_amended_at: null,
            retrieved_at: TODAY,
          },
        ],
        status: 'ok',
        cached: false,
        stale_as_of: null,
        warnings: [],
      };
    },
    async getLegislation() {
      return LAW;
    },
  };
}

const backend: SourceBackend = {
  searchDecisions: async () => ({ results: [hitBackend()], hasMore: false, stale: false }),
  getDecision: async () => {
    throw new Error('ağ yok');
  },
  searchLegislation: async () => ({ results: [] }),
  getLegislationArticles: async () => ({
    law_no: '6098',
    law_name: 'Türk Borçlar Kanunu',
    url: 'https://www.mevzuat.gov.tr/MevzuatMetin/1.5.6098.pdf',
    retrieved_at: TODAY,
    last_amended_at: null,
    articles: [{ article_no: '352', heading: null, markdown: 'Kiracı…', repealed: false }],
  }),
};

function hitBackend() {
  return {
    source: 'bedesten' as const,
    document_id: '1000001',
    court_type: 'yargitay' as const,
    court: 'Yargıtay',
    chamber: '3. Hukuk Dairesi',
    esas_no: '2024/100',
    karar_no: '2025/200',
    decision_date: '2025-01-02',
    title: 't',
    snippet: null,
    url: 'https://mevzuat.adalet.gov.tr/ictihat/1000001',
    retrieved_at: TODAY,
  };
}

/** Künye denetçisinin yerine geçen sahte: ilk okumada `running`, ikincide `completed`. */
function fakeKunye(): KunyeChecker {
  const jobs = new Map<string, { owner: string; reads: number }>();
  return {
    start(id: string, owner: string) {
      jobs.set(id, { owner, reads: 0 });
    },
    get(id: string, owner: string) {
      const j = jobs.get(id);
      if (!j || j.owner !== owner) return null;
      j.reads += 1;
      const done = j.reads > 1;
      return {
        checkId: id,
        status: done ? 'completed' : 'running',
        summary: { distinct: 1, verified: 0, attention: 1, excluded: 0, notChecked: 0 },
        results: done
          ? [
              {
                raw: 'Yargıtay 3. HD, E. 2024/1, K. 2025/9',
                kind: 'decision',
                status: 'not_found',
                reason: 'near_miss',
                kunye: null,
                nearMiss: { kunye: 'Yargıtay 3. HD, E. 2024/1, K. 2025/1', diffs: ['karar'] },
                url: null,
              },
            ]
          : [],
      };
    },
  } as never;
}

function setup(opts: { mock?: boolean; over?: Partial<McpToolDeps> } = {}) {
  const store = Store.open(':memory:');
  const settings = new Settings(store);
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
    ...(opts.mock === false
      ? {}
      : { gateEnv: { edaEnv: 'test', mockLlm: true, devRealLlm: null } }),
  });
  const deps: McpToolDeps = {
    actor: async () => ACTOR,
    chat,
    research: buildResearchDeps(fakeSource(), { uuid }),
    kunye: fakeKunye(),
    uuid,
    now: () => new Date(),
    sleep: async () => undefined,
    ...opts.over,
  };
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
    mcp: {
      handler: createEdaMcpHandler(deps, { version: 'test' }),
      stdio: { command: '/usr/bin/node', args: ['/uyg/src/main.ts', '--mcp'] },
    },
    uiDir: null,
    uuid,
  });
  return { app, chat, settings, token: settings.mcpToken() };
}

type Setup = ReturnType<typeof setup>;

async function connect(s: Setup, mode: 'legacy' | 'auto' = 'legacy', token = s.token) {
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}${MCP_PATH}`), {
    fetch: (url, init) => Promise.resolve(s.app.request(String(url), init)),
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  const client = new Client(
    { name: 'test', version: '1.0.0' },
    mode === 'auto' ? { versionNegotiation: { mode: 'auto' } } : {},
  );
  await client.connect(transport);
  return client;
}

function textOf(r: { content?: unknown }): string {
  const c = (r.content as { type: string; text?: string }[] | undefined) ?? [];
  return c.map((x) => x.text ?? '').join('');
}

const INIT = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 't', version: '1' },
  },
});
const MCP_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

describe('MCP anahtar kapısı', () => {
  it('anahtarsız, yanlış ve Basic anahtarlı istek 401; doğru anahtar initialize alır', async () => {
    const s = setup();
    const post = (authorization?: string) =>
      s.app.request(`${BASE}${MCP_PATH}`, {
        method: 'POST',
        headers: { ...MCP_HEADERS, ...(authorization ? { authorization } : {}) },
        body: INIT,
      });
    const none = await post();
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toContain('Bearer');
    expect(await none.text()).toBe('');
    expect((await post(`Bearer ${'b'.repeat(43)}`)).status).toBe(401);
    expect((await post(`Basic ${s.token}`)).status).toBe(401);
    const ok = await post(`Bearer ${s.token}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    const data = (await ok.text()).split('\n').find((l) => l.startsWith('data:')) ?? '';
    const body = JSON.parse(data.slice(5)) as { result: { serverInfo: { name: string } } };
    expect(body.result.serverInfo.name).toBe('eda-hukuk');
  });

  it('bearerMatches yalnız tam eşleşmede; kısa anahtar hiçbir zaman eşleşmez', () => {
    const t = 'a'.repeat(43);
    expect(bearerMatches(`Bearer ${t}`, t)).toBe(true);
    expect(bearerMatches(`bearer ${t}`, t)).toBe(true);
    expect(bearerMatches(`Bearer ${t}x`, t)).toBe(false);
    expect(bearerMatches(undefined, t)).toBe(false);
    expect(bearerMatches('Bearer ', t)).toBe(false);
    expect(bearerMatches('Bearer kisa', 'kisa')).toBe(false);
  });

  it('büyük gövde 413; başka siteden tarayıcı isteği 403', async () => {
    const s = setup();
    const big = await s.app.request(`${BASE}${MCP_PATH}`, {
      method: 'POST',
      headers: {
        ...MCP_HEADERS,
        authorization: `Bearer ${s.token}`,
        'content-length': String(1024 * 1024),
      },
      body: 'x',
    });
    expect(big.status).toBe(413);
    const cross = await s.app.request(`${BASE}${MCP_PATH}`, {
      method: 'POST',
      headers: {
        ...MCP_HEADERS,
        authorization: `Bearer ${s.token}`,
        origin: 'https://kotu.example',
      },
      body: INIT,
    });
    expect(cross.status).toBe(403);
  });

  it('ayarlar: bağlantı bilgisi ve anahtar yenileme (eski anahtar artık geçmez)', async () => {
    const s = setup();
    const info = (await (await s.app.request(`${BASE}/api/mcp`)).json()) as {
      url: string;
      anahtar: string;
      stdio: { command: string; args: string[] };
    };
    expect(info).toEqual({
      url: `http://127.0.0.1:${PORT}/mcp`,
      anahtar: s.token,
      stdio: { command: '/usr/bin/node', args: ['/uyg/src/main.ts', '--mcp'] },
    });
    expect(info.anahtar.length).toBeGreaterThanOrEqual(43);
    const fresh = (await (
      await s.app.request(`${BASE}/api/mcp/yenile`, { method: 'POST', headers: { origin: BASE } })
    ).json()) as { anahtar: string };
    expect(fresh.anahtar).not.toBe(s.token);
    const old = await s.app.request(`${BASE}${MCP_PATH}`, {
      method: 'POST',
      headers: { ...MCP_HEADERS, authorization: `Bearer ${s.token}` },
      body: INIT,
    });
    expect(old.status).toBe(401);
    const cross = await s.app.request(`${BASE}/api/mcp/yenile`, {
      method: 'POST',
      headers: { origin: 'https://kotu.example' },
    });
    expect(cross.status).toBe(403);
  });
});
describe('MCP istemcileri ve araçlar', () => {
  it.each(['legacy', 'auto'] as const)('%s istemci araç listesini alır', async (mode) => {
    const client = await connect(setup(), mode);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        'hukuk_sor',
        'karar_ara',
        'karar_getir',
        'kunye_dogrula',
        'madde_getir',
        'mevzuat_ara',
      ].sort(),
    );
    const readOnly = tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);
    expect(readOnly).not.toContain('hukuk_sor');
    expect(readOnly).toHaveLength(5);
    await client.close();
  });

  it('karar_ara canlı kaynaktan sonuç döner; karar_getir bölümleri getirir', async () => {
    const client = await connect(setup());
    const found = await client.callTool({
      name: 'karar_ara',
      arguments: { sorgu: 'tahliye taahhüdü' },
    });
    expect(found.isError).toBeFalsy();
    const out = found.structuredContent as { sonuclar: { karar_id: string; esas_no: string }[] };
    expect(out.sonuclar.map((s) => s.esas_no)).toEqual(['2024/1', '2024/2']);
    const id = out.sonuclar[0]?.karar_id ?? '';
    const doc = await client.callTool({ name: 'karar_getir', arguments: { karar_id: id } });
    expect(doc.isError).toBeFalsy();
    const d = doc.structuredContent as {
      bolumler: { rol: string; metin: string }[];
      kunye: string;
    };
    expect(d.bolumler.map((b) => b.rol)).toEqual(['kunye', 'gerekce']);
    expect(d.bolumler[1]?.metin).toContain('gerekçe');
    expect(d.kunye).toContain('2024/1');
    await client.close();
  });

  it('kişisel veri içeren karar sorgusu kaynağa gitmez, anlaşılır hata döner', async () => {
    const client = await connect(setup());
    const r = await client.callTool({
      name: 'karar_ara',
      arguments: { sorgu: 'davacı 10000000146 tahliye' },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('kişisel veri');
    await client.close();
  });

  it('mevzuat_ara ve madde_getir; geçersiz madde numarası şemada reddedilir', async () => {
    const client = await connect(setup());
    const s = await client.callTool({ name: 'mevzuat_ara', arguments: { sorgu: 'kira tahliye' } });
    expect(s.isError).toBeFalsy();
    expect((s.structuredContent as { sonuclar: unknown[] }).sonuclar.length).toBe(1);
    const a = await client.callTool({
      name: 'madde_getir',
      arguments: { kanun_no: '6098', madde_no: '352' },
    });
    expect(a.isError).toBeFalsy();
    const art = a.structuredContent as { madde_no: string; metin: string; kanun_adi: string };
    expect(art.madde_no).toBe('352');
    expect(art.metin).toContain('fıkra 352');
    expect(art.metin).not.toContain('**');
    const bad = await client.callTool({
      name: 'madde_getir',
      arguments: { kanun_no: '6098', madde_no: '352; DROP' },
    });
    expect(bad.isError).toBe(true);
    await client.close();
  });

  it('hukuk_sor yanıt ve kaynak döner, sohbet uygulama geçmişine yazılır; sohbet_id ile devam eder', async () => {
    const st = setup();
    const chat = st.chat;
    const client = await connect(st);
    const r = await client.callTool({
      name: 'hukuk_sor',
      arguments: { soru: '/senaryo chat_tool_search Tahliye taahhüdü ne zaman geçerli?' },
    });
    expect(r.isError).toBeFalsy();
    const out = r.structuredContent as {
      sohbet_id: string;
      yanit: string;
      kaynaklar: { etiket: string; kunye: string }[];
    };
    expect(out.yanit.length).toBeGreaterThan(20);
    expect(out.kaynaklar.length).toBeGreaterThan(0);
    for (const k of out.kaynaklar) expect(out.yanit).toContain(`[${k.etiket}]`);
    const listed = await chat.persistence.list(ACTOR);
    expect(listed.map((c) => c.id)).toContain(out.sohbet_id);
    const again = await client.callTool({
      name: 'hukuk_sor',
      arguments: { soru: 'Peki süresi ne kadar?', sohbet_id: out.sohbet_id },
    });
    expect(again.isError).toBeFalsy();
    const session = await chat.persistence.load(ACTOR, out.sohbet_id);
    expect(session?.ui.filter((m) => m.role === 'user')).toHaveLength(2);
    await client.close();
  });

  it('anahtar yoksa hukuk_sor ayarlara yönlendirir ve boş sohbet bırakmaz', async () => {
    const st = setup({ mock: false });
    const chat = st.chat;
    const client = await connect(st);
    const r = await client.callTool({ name: 'hukuk_sor', arguments: { soru: 'Kira artışı?' } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('Anthropic API anahtarınızı');
    expect(await chat.persistence.list(ACTOR)).toEqual([]);
    await client.close();
  });

  it('bilinmeyen sohbet_id: anlaşılır hata', async () => {
    const client = await connect(setup());
    const r = await client.callTool({
      name: 'hukuk_sor',
      arguments: { soru: 'Merhaba', sohbet_id: '00000000-0000-7000-8000-000000000001' },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('Sohbet bulunamadı');
    await client.close();
  });

  it('kunye_dogrula iş bitene dek bekler ve en yakın doğru kaydı bildirir', async () => {
    const client = await connect(setup());
    const r = await client.callTool({
      name: 'kunye_dogrula',
      arguments: { metin: 'Örnek dilekçe: Yargıtay 3. HD, E. 2024/1, K. 2025/9 sayılı karar.' },
    });
    expect(r.isError).toBeFalsy();
    const out = r.structuredContent as {
      durum: string;
      sonuclar: { en_yakin: { kunye: string } | null }[];
    };
    expect(out.durum).toBe('completed');
    expect(out.sonuclar[0]?.en_yakin?.kunye).toContain('K. 2025/1');
    await client.close();
  });

  it('bağlı olmayan servis: aracın kurulumda etkin olmadığı söylenir', async () => {
    const client = await connect(setup({ over: { research: undefined } }));
    const r = await client.callTool({ name: 'mevzuat_ara', arguments: { sorgu: 'kira' } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('etkin değil');
    await client.close();
  });

  it('kaynak hatası iç ayrıntı sızdırmaz', async () => {
    const source = fakeSource();
    source.searchLegislation = async () => {
      throw new LiveSourceError('SOURCE_UNAVAILABLE', 'network');
    };
    const client = await connect(
      setup({ over: { research: buildResearchDeps(source, { uuid }) } }),
    );
    const r = await client.callTool({ name: 'mevzuat_ara', arguments: { sorgu: 'kira' } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('ulaşılamıyor');
    expect(textOf(r)).not.toContain('network');
    await client.close();
  });
});

describe('stdio kipi (gerçek süreç)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('initialize ve araç listesi; stdout yalnız JSON-RPC satırları', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eda-mcp-'));
    dirs.push(dir);
    const child = spawn(
      process.execPath,
      [join(import.meta.dirname, '..', 'src', 'main.ts'), '--mcp'],
      {
        // biome-ignore lint/style/noProcessEnv: alt süreç ortamı devralır; yalnız geçici veri klasörü eklenir.
        env: { ...process.env, EDA_DATA_DIR: join(dir, 'veri') },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      out += d;
    });
    const lines = () => out.split('\n').filter((l) => l.trim() !== '');
    const waitFor = async (n: number) => {
      const until = Date.now() + 20_000;
      while (lines().length < n) {
        if (Date.now() > until) throw new Error(`stdio yanıtı gelmedi: ${out}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    };
    const send = (m: object) => child.stdin.write(`${JSON.stringify(m)}\n`);
    send(JSON.parse(INIT) as object);
    await waitFor(1);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    await waitFor(2);
    child.stdin.end();
    await new Promise((r) => child.once('exit', r));
    const msgs = lines().map(
      (l) => JSON.parse(l) as { id: number; result: Record<string, unknown> },
    );
    const [init, list] = msgs;
    if (init === undefined || list === undefined) throw new Error('eksik yanıt');
    expect((init.result.serverInfo as { name: string }).name).toBe('eda-hukuk');
    const tools = (list.result.tools as { name: string }[]).map((t) => t.name).sort();
    expect(tools).toEqual(
      [
        'hukuk_sor',
        'karar_ara',
        'karar_getir',
        'kunye_dogrula',
        'madde_getir',
        'mevzuat_ara',
      ].sort(),
    );
  }, 30_000);
});
