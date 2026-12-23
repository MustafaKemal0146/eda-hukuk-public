// Kişisel uygulamanın MCP sunucusu: Claude Desktop, Claude Code ve diğer MCP istemcileri E.D.A Hukuk'a
// bağlanıp soru sorabilir, karar ve mevzuat arayabilir, künye doğrulayabilir. İki yol: HTTP (`/mcp`,
// yerel anahtarla; her istekte yeni durumsuz `McpServer`) ve stdio (`main.ts --mcp`).
import { ARTICLE_NO_URL_PATTERN } from '@eda/contracts/api';
import { SEARCH_COURT_TYPES } from '@eda/contracts/enums';
import { createMcpHandler, McpServer, type ServerContext } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import {
  hukukSor,
  kararAra,
  kararGetir,
  kunyeDogrula,
  type McpToolDeps,
  maddeGetir,
  mevzuatAra,
  toToolError,
} from './tools.ts';

export const MCP_MAX_BODY_BYTES = 256 * 1024;

const IsoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-AA-GG biçiminde olmalı');

type ToolResult = {
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

async function run(fn: () => Promise<object>): Promise<ToolResult> {
  try {
    const out = await fn();
    return {
      content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
      structuredContent: out as Record<string, unknown>,
    };
  } catch (err) {
    const e = toToolError(err);
    return {
      content: [{ type: 'text', text: `${e.message} (kod: ${e.code})` }],
      isError: true,
    };
  }
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: true } as const;

export function createEdaMcpServer(deps: McpToolDeps, version: string): McpServer {
  const server = new McpServer(
    { name: 'eda-hukuk', version },
    {
      capabilities: { tools: { listChanged: false } },
      instructions:
        'E.D.A Hukuk: Türk hukuku asistanı. Karar ve mevzuat resmî kaynaklardan (UYAP Emsal/Bedesten, AYM, ' +
        'Uyuşmazlık Mahkemesi, mevzuat.gov.tr) canlı getirilir. Yanıtlardaki [K1] gibi etiketler kaynaklar ' +
        'listesine işaret eder. Kişisel veri içeren sorgular resmî kaynaklara gönderilmez.',
    },
  );
  const signalOf = (ctx: ServerContext): AbortSignal =>
    (ctx as { mcpReq?: { signal?: AbortSignal } }).mcpReq?.signal ?? new AbortController().signal;

  server.registerTool(
    'hukuk_sor',
    {
      title: 'Hukuki soru sor',
      description:
        'E.D.A Hukuk asistanına Türk hukukuyla ilgili bir soru sorar. Asistan ilgili kararları ve mevzuatı ' +
        'resmî kaynaklardan bulur ve kaynak gösteren bir yanıt yazar. Aynı konuda devam etmek için önceki ' +
        "yanıttaki sohbet_id'yi verin. Kullanıcının uygulamada tanımladığı Anthropic API anahtarı kullanılır.",
      inputSchema: z.object({
        soru: z.string().trim().min(2).max(8000).describe('Sorulacak soru (Türkçe).'),
        derin: z
          .boolean()
          .optional()
          .describe('true: daha ayrıntılı ve yavaş model. Varsayılan hızlı model.'),
        sohbet_id: z.uuid().optional().describe('Önceki yanıttaki sohbet kimliği (devam için).'),
      }),
      annotations: { title: 'Hukuki soru sor', ...READ_ONLY, readOnlyHint: false },
    },
    async (args) => run(() => hukukSor(deps, args)),
  );

  server.registerTool(
    'karar_ara',
    {
      title: 'Karar ara',
      description:
        'Yargıtay, Danıştay, istinaf, AYM ve Uyuşmazlık Mahkemesi kararlarında resmî kaynaklarda canlı arama ' +
        'yapar. Sonuçtaki karar_id ile karar_getir aracı tam metni getirir. Sorguya kişisel veri yazmayın.',
      inputSchema: z.object({
        sorgu: z
          .string()
          .trim()
          .min(2)
          .max(500)
          .describe('Arama ifadesi veya esas/karar numarası.'),
        mahkemeler: z
          .array(z.enum(SEARCH_COURT_TYPES))
          .max(SEARCH_COURT_TYPES.length)
          .optional()
          .describe('Mahkeme türü süzgeci; boş bırakılırsa hepsi.'),
        baslangic: IsoDay.optional().describe('Karar tarihi alt sınırı (YYYY-AA-GG).'),
        bitis: IsoDay.optional().describe('Karar tarihi üst sınırı (YYYY-AA-GG).'),
      }),
      annotations: { title: 'Karar ara', ...READ_ONLY },
    },
    async (args, ctx) => run(() => kararAra(deps, args, signalOf(ctx))),
  );

  server.registerTool(
    'karar_getir',
    {
      title: 'Kararın tam metni',
      description:
        'karar_ara sonucundaki karar_id ile kararın künyesini ve bölüm bölüm tam metnini getirir.',
      inputSchema: z.object({ karar_id: z.string().min(1).max(400) }),
      annotations: { title: 'Kararın tam metni', ...READ_ONLY },
    },
    async (args, ctx) => run(() => kararGetir(deps, args, signalOf(ctx))),
  );

  server.registerTool(
    'mevzuat_ara',
    {
      title: 'Mevzuat ara',
      description:
        'mevzuat.gov.tr üzerinde kanun, KHK, CBK ve yönetmelik arar. Kanun numarası biliniyorsa kanun_no ile daraltın.',
      inputSchema: z.object({
        sorgu: z.string().trim().min(2).max(500),
        kanun_no: z
          .string()
          .regex(/^\d{1,5}$/)
          .optional()
          .describe('Ör. 6098 (Türk Borçlar Kanunu).'),
      }),
      annotations: { title: 'Mevzuat ara', ...READ_ONLY },
    },
    async (args, ctx) => run(() => mevzuatAra(deps, args, signalOf(ctx))),
  );

  server.registerTool(
    'madde_getir',
    {
      title: 'Kanun maddesi',
      description:
        'Bir kanun maddesinin güncel metnini resmî kaynaktan getirir (ör. kanun_no 6098, madde_no 352).',
      inputSchema: z.object({
        kanun_no: z.string().regex(/^\d{1,5}$/),
        madde_no: z
          .string()
          .regex(ARTICLE_NO_URL_PATTERN)
          .describe('Madde numarası: "352", harfli "352-A", geçici "G5", ek "E3".'),
      }),
      annotations: { title: 'Kanun maddesi', ...READ_ONLY },
    },
    async (args, ctx) => run(() => maddeGetir(deps, args, signalOf(ctx))),
  );

  server.registerTool(
    'kunye_dogrula',
    {
      title: 'Künye doğrula',
      description:
        'Bir metindeki (dilekçe, mütalaa vb.) karar künyelerini ve kanun madde atıflarını resmî kaynaklarda ' +
        'kontrol eder; yanlış veya bulunamayan atıfları ve en yakın doğru kaydı bildirir.',
      inputSchema: z.object({ metin: z.string().min(20).max(200_000) }),
      annotations: { title: 'Künye doğrula', ...READ_ONLY },
    },
    async (args, ctx) => run(() => kunyeDogrula(deps, args, signalOf(ctx))),
  );

  return server;
}

/** Web standardı (`Request` → `Response`) MCP işleyicisi; 2025 ve 2026 istemcilerini karşılar. */
export function createEdaMcpHandler(
  deps: McpToolDeps,
  opts: { version: string; onerror?: (err: Error) => void },
): (req: Request) => Promise<Response> {
  const handler = createMcpHandler(() => createEdaMcpServer(deps, opts.version), {
    legacy: 'stateless',
    responseMode: 'auto',
    maxRequestBodySize: MCP_MAX_BODY_BYTES,
    ...(opts.onerror === undefined ? {} : { onerror: opts.onerror }),
  });
  return (req) => handler.fetch(req);
}

/** stdio üzerinden MCP (Claude Desktop vb. `command` ile başlatır). Yalnız stdout protokole ayrılır. */
export function serveEdaStdio(
  deps: McpToolDeps,
  opts: { version: string; onerror?: (err: Error) => void },
): { close(): Promise<void> } {
  return serveStdio(() => createEdaMcpServer(deps, opts.version), {
    legacy: 'serve',
    ...(opts.onerror === undefined ? {} : { onerror: opts.onerror }),
  });
}
