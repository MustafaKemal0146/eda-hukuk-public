// Süreç içi yargi-mcp (yalnız tek süreçli kişisel uygulama): aynı araçlar, aynı kaynak bağdaştırıcıları ve
// aynı kural setleri (kova, kesici, önbellek) çalışır; fark yalnız şudur:
//  - ağ yerine doğrudan işleyici çağrısı (istemci `fetch`'i süreç içinde `handler.fetch`'e bağlanır),
//  - servis JWT'si yok (aynı süreç; dışarıya açık uç yok),
//  - dayanıklılık durumu bellekte (tek replika; `resilience/memory.ts`).
// Kurumsal kurulum bunu KULLANMAZ: orada yargi-mcp ayrı servistir (JWT + valkey-cache).
import type { SourceCode } from '@eda/contracts/enums';
import type { EdaLogger } from '@eda/observability/logger';
import { createCore } from './app.ts';
import { defaultSourcesConfig } from './config/sources.ts';
import { createFetchTransport, type Transport } from './http/fetch.ts';
import { memoryState } from './resilience/memory.ts';

/** Kişisel kurulumda varsayılan açık kaynaklar (kurumsal compose ile aynı küme). */
export const DEFAULT_SOURCES: readonly SourceCode[] = [
  'bedesten',
  'anayasa',
  'uyusmazlik',
  'mevzuat',
];

export interface InProcessYargiOptions {
  readonly logger: EdaLogger;
  /** Resmî portallara giden isteklerin `User-Agent` değeri. */
  readonly userAgent: string;
  readonly enabledSources?: readonly SourceCode[];
  /** Test ve kayıt oynatma için; verilmezse genel `fetch` ile doğrudan portallara gidilir. */
  readonly transport?: Transport;
  readonly now?: () => number;
}

export interface InProcessYargi {
  /** `createYargiMcpClient({ fetch })` için: istek süreç içinde MCP işleyicisine gider. */
  readonly fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  /** İstemci URL'si (yalnız biçim için; ağa çıkmaz). */
  readonly url: string;
}

export function createInProcessYargi(opts: InProcessYargiOptions): InProcessYargi {
  const cfg = defaultSourcesConfig();
  const now = opts.now ?? Date.now;
  const { handler } = createCore({
    transport: opts.transport ?? createFetchTransport(),
    enabledSources: new Set(opts.enabledSources ?? DEFAULT_SOURCES),
    userAgent: opts.userAgent,
    logger: opts.logger,
    state: memoryState(cfg, now),
    cfg,
    now,
  });
  return {
    url: 'http://yargi-mcp.local/mcp',
    fetch: (input, init) =>
      handler.fetch(new Request(input, init), {
        authInfo: { token: 'local', clientId: 'kisisel', scopes: [] },
      }),
  };
}
