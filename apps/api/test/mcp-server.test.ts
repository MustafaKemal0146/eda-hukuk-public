// Yerel MCP sunucusu (kişisel kurulum, `/mcp`): yerel anahtar kapısı, 2025 (eski) ve 2026 istemcileri,
// araçların uygulama servislerine bağlanması (mock sohbet, sahte resmî kaynak), hata iletileri ve
// stdio köprüsü. Veri sentetiktir ("Örnek").
import { AiCatalog, createGateway, loadBundledFixture, type SourceBackend } from '@eda/ai';
import type {
  McpGetDecisionResult,
  McpGetLegislationLiveResult,
  NormalizedDecisionValue,
} from '@eda/contracts/mcp';
import { AI_CATALOG_SEED } from '@eda/db/ai-catalog';
import { createLogger } from '@eda/observability/logger';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { createAppSurface } from '../src/app.ts';
import { ActiveTurns, MemoryChatPersistence } from '../src/chat/persistence.ts';
import type { ChatDeps } from '../src/chat/turn.ts';
import { createReadiness } from '../src/health/ready.ts';
import { bearerMatches, MCP_PATH } from '../src/mcp/route.ts';
import { createEdaMcpHandler } from '../src/mcp/server.ts';
import { createBridge } from '../src/mcp/stdio.ts';
import type { McpToolDeps } from '../src/mcp/tools.ts';
import { uuidv7 } from '../src/middleware/request-id.ts';
import type { KunyeCheckRouteDeps } from '../src/routes/kunye-checks.ts';
import { buildResearchDeps } from '../src/services/research.ts';
import { type LiveSource, LiveSourceError } from '../src/services/sources/live-source.ts';

const TOKEN = 'a'.repeat(43);
const TODAY = '2026-10-10';
const ACTOR = { orgId: 'org-1', userId: 'user-1' };
const silent = { write: () => undefined };
const logger = createLogger({ service: 'eda-api-test', destination: silent });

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
        retrieved_at: TODAY,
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
    retrieved_at: TODAY,
    last_amended_at: null,
    articles: [{ article_no: '352', heading: null, markdown: 'Kiracı…', repealed: false }],
  }),
};

function chatDeps(over: Partial<ChatDeps> = {}): ChatDeps {
  return {
    gateway: createGateway({
      catalog: AiCatalog.parse(AI_CATALOG_SEED),
      env: { edaEnv: 'test', mockLlm: true, devRealLlm: null },
      secrets: { deepseekApiKey: null, pseudonymKey: new Uint8Array(32) },
      loadFixture: loadBundledFixture,
    }),
    backend,
    persistence: new MemoryChatPersistence(),
    active: new ActiveTurns(),
    pseudonymKey: new Uint8Array(32),
    logger,
    allowScenarioPrefix: true,
    uuid: () => uuidv7(),
    ...over,
  };
}

/** Künye denetçisinin yerine geçen sahte: ilk okumada `running`, ikincide `completed`. */
function fakeKunye(): KunyeCheckRouteDeps {
  const jobs = new Map<string, { owner: string; reads: number; text: string }>();
  const checker = {
    start(id: string, owner: string, text: string) {
      jobs.set(id, { owner, reads: 0, text });
    },
    get(id: string, owner: string) {
      const j = jobs.get(id);
      if (!j || j.owner !== owner) return null;
      j.reads += 1;
      const done = j.reads > 1;
      return {
        checkId: id,
        status: done ? 'completed' : 'running',
        summary: {
          distinct: 1,
          verified: 0,
          attention: 1,
          excluded: 0,
          notChecked: 0,
          progress: { done: done ? 1 : 0, total: 1 },
        },
        results: done
          ? [
              {
                id: 'r1',
                kind: 'decision',
                raw: 'Yargıtay 3. HD, E. 2024/1, K. 2025/9',
                status: 'not_found',
                reason: 'near_miss',
                kunye: null,
                nearMiss: { kunye: 'Yargıtay 3. HD, E. 2024/1, K. 2025/1', diffs: ['karar'] },
                source: 'bedesten',
                url: null,
                href: null,
                occurrences: [],
              },
            ]
          : [],
        paragraphs: [],
        createdAt: new Date().toISOString(),
        completedAt: done ? new Date().toISOString() : null,
      };
    },
  };
  return { checker: checker as never, uuid: () => uuidv7(), now: () => new Date() };
}

function toolDeps(over: Partial<McpToolDeps> = {}): McpToolDeps {
  return {
    actor: async () => ACTOR,
    chat: chatDeps(),
    research: buildResearchDeps(fakeSource(), { uuid: () => uuidv7() }),
    kunyeChecks: fakeKunye(),
    uuid: () => uuidv7(),
    now: () => new Date(),
    sleep: async () => undefined,
    ...over,
  };
}

function app(deps: McpToolDeps = toolDeps()) {
  return createAppSurface({
    surface: 'app',
    logger,
    state: { draining: false },
    maintenanceMode: () => false,
    jsonBodyMaxBytes: 1024 * 1024,
    ready: createReadiness({ probes: [], cacheMs: 0, version: 'test', state: { draining: false } }),
    mcp: { token: TOKEN, handler: createEdaMcpHandler(deps, { version: 'test' }) },
  }).app;
}

type App = ReturnType<typeof app>;

async function connect(a: App, mode: 'legacy' | 'auto' = 'legacy', token = TOKEN) {
  const transport = new StreamableHTTPClientTransport(new URL(`http://localhost${MCP_PATH}`), {
    fetch: (url, init) => Promise.resolve(a.request(String(url), init)),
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

describe('MCP anahtar kapısı', () => {
  it('anahtarsız ve yanlış anahtarlı istek 401, gövdesiz; araçlara ulaşmaz', async () => {
    const a = app();
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    const none = await a.request(MCP_PATH, { method: 'POST', headers, body: INIT });
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toContain('Bearer');
    expect(await none.text()).toBe('');
    const wrong = await a.request(MCP_PATH, {
      method: 'POST',
      headers: { ...headers, authorization: `Bearer ${'b'.repeat(43)}` },
      body: INIT,
    });
    expect(wrong.status).toBe(401);
    const basic = await a.request(MCP_PATH, {
      method: 'POST',
      headers: { ...headers, authorization: `Basic ${TOKEN}` },
      body: INIT,
    });
    expect(basic.status).toBe(401);
  });

  it('doğru anahtarla initialize yanıtı döner, önbelleğe alınmaz', async () => {
    const r = await app().request(MCP_PATH, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${TOKEN}`,
      },
      body: INIT,
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    // 2025 istemcisine yanıt SSE çerçevesindedir.
    const data = (await r.text()).split('\n').find((l) => l.startsWith('data:')) ?? '';
    const body = JSON.parse(data.slice(5)) as { result: { serverInfo: { name: string } } };
    expect(body.result.serverInfo.name).toBe('eda-hukuk');
  });

  it('kısa anahtarla sunucu kurulmaz; bearerMatches yalnız tam eşleşmede doğru', () => {
    expect(() =>
      createAppSurface({
        surface: 'app',
        logger,
        state: { draining: false },
        maintenanceMode: () => false,
        jsonBodyMaxBytes: 1024,
        ready: createReadiness({
          probes: [],
          cacheMs: 0,
          version: 't',
          state: { draining: false },
        }),
        mcp: { token: 'kisa', handler: async () => new Response(null) },
      }),
    ).toThrow(/en az 32/);
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(bearerMatches(`Bearer ${TOKEN.slice(1)}`, TOKEN)).toBe(false);
    expect(bearerMatches(undefined, TOKEN)).toBe(false);
    expect(bearerMatches('Bearer ', TOKEN)).toBe(false);
  });

  it('büyük gövde 413', async () => {
    const r = await app().request(MCP_PATH, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${TOKEN}`,
        'content-length': String(1024 * 1024),
      },
      body: 'x',
    });
    expect(r.status).toBe(413);
  });
});

describe('MCP istemcileri ve araçlar', () => {
  it.each(['legacy', 'auto'] as const)('%s istemci araç listesini alır', async (mode) => {
    const client = await connect(app(), mode);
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
    const client = await connect(app());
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
    const client = await connect(app());
    const r = await client.callTool({
      name: 'karar_ara',
      arguments: { sorgu: 'davacı 10000000146 tahliye' },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('kişisel veri');
    await client.close();
  });

  it('mevzuat_ara ve madde_getir; geçersiz madde numarası şemada reddedilir', async () => {
    const client = await connect(app());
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
    const chat = chatDeps();
    const client = await connect(app(toolDeps({ chat })));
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
    const chat = chatDeps({
      gateway: createGateway({
        catalog: AiCatalog.parse(AI_CATALOG_SEED),
        env: { edaEnv: 'test', mockLlm: false, devRealLlm: null },
        secrets: { deepseekApiKey: null, pseudonymKey: new Uint8Array(32) },
        loadFixture: loadBundledFixture,
      }),
      resolveApiKey: async () => ({ missing: 'own' }),
    });
    const client = await connect(app(toolDeps({ chat })));
    const r = await client.callTool({ name: 'hukuk_sor', arguments: { soru: 'Kira artışı?' } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('Ayarlar');
    expect(await chat.persistence.list(ACTOR)).toEqual([]);
    await client.close();
  });

  it('bilinmeyen sohbet_id: anlaşılır hata', async () => {
    const client = await connect(app());
    const r = await client.callTool({
      name: 'hukuk_sor',
      arguments: { soru: 'Merhaba', sohbet_id: '00000000-0000-7000-8000-000000000001' },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('Sohbet bulunamadı');
    await client.close();
  });

  it('kunye_dogrula iş bitene dek bekler ve en yakın doğru kaydı bildirir', async () => {
    const client = await connect(app());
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
    const client = await connect(app(toolDeps({ research: undefined as never })));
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
      app(toolDeps({ research: buildResearchDeps(source, { uuid: () => uuidv7() }) })),
    );
    const r = await client.callTool({ name: 'mevzuat_ara', arguments: { sorgu: 'kira' } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('ulaşılamıyor');
    expect(textOf(r)).not.toContain('network');
    await client.close();
  });
});

describe('stdio köprüsü', () => {
  function bridge(a: App, token = TOKEN) {
    const out: string[] = [];
    const logs: string[] = [];
    const handle = createBridge({
      url: `http://localhost${MCP_PATH}`,
      token,
      fetch: (url, init) => Promise.resolve(a.request(url, init)),
      write: (l) => out.push(l),
      log: (m) => logs.push(m),
    });
    return { handle, out, logs };
  }

  it('initialize, initialized bildirimi ve araç çağrısını satır satır iletir', async () => {
    const { handle, out } = bridge(app());
    await handle(INIT);
    await handle(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
    await handle(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'madde_getir', arguments: { kanun_no: '6098', madde_no: '352' } },
      }),
    );
    expect(out).toHaveLength(2);
    const init = JSON.parse(out[0] ?? '') as { id: number; result: { protocolVersion: string } };
    expect(init.id).toBe(1);
    expect(init.result.protocolVersion).toBe('2025-06-18');
    const call = JSON.parse(out[1] ?? '') as { id: number; result: { isError?: boolean } };
    expect(call.id).toBe(2);
    expect(call.result.isError).toBeFalsy();
  });

  it('yanlış anahtar, ulaşılamayan sunucu ve bozuk satırda JSON-RPC hatası yazar', async () => {
    const wrong = bridge(app(), 'c'.repeat(43));
    await wrong.handle(INIT);
    expect(JSON.parse(wrong.out[0] ?? '').error.message).toContain('anahtar');

    const out: string[] = [];
    const down = createBridge({
      url: 'http://localhost/mcp',
      token: TOKEN,
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
      write: (l) => out.push(l),
    });
    await down(INIT);
    expect(JSON.parse(out[0] ?? '').error.message).toContain('ulaşılamadı');
    await down('{bozuk');
    expect(JSON.parse(out[1] ?? '').error.code).toBe(-32700);
    await down('   ');
    expect(out).toHaveLength(2);
  });
});
