// Sohbet motorunun kişisel uygulamadaki bağlantısı: kurumsal api ile AYNI motor (`@eda/assistant`),
// yalnız depo (SQLite), anahtar (kullanıcının kendi Anthropic anahtarı) ve resmî kaynak bağlantısı
// (süreç içi yargi-mcp) farklıdır. Maskeleme (KVKK) ve atıf doğrulama aynen çalışır.
import {
  AiCatalog,
  createGateway,
  type DictionaryProvider,
  type GateEnv,
  loadBundledFixture,
  type SourceBackend,
  SourceError,
} from '@eda/ai';
import { createYargiMcpClient } from '@eda/ai/mcp';
import { createMcpBackend } from '@eda/assistant/chat/mcp-backend';
import { ActiveTurns } from '@eda/assistant/chat/persistence';
import type { ChatAttachments, McpClientProvider } from '@eda/assistant/chat/ports';
import type { ChatDeps } from '@eda/assistant/chat/turn';
import { KunyeChecker } from '@eda/assistant/kunye';
import { buildResearchDeps, type ResearchDeps } from '@eda/assistant/research';
import { LiveQuota } from '@eda/assistant/research/search-store';
import { createMcpLiveSource } from '@eda/assistant/research/sources';
import { AI_CATALOG_SEED } from '@eda/db/ai-catalog';
import type { EdaLogger } from '@eda/observability/logger';
import { createInProcessYargi, type InProcessYargiOptions } from '@eda/yargi-mcp/inprocess';
import type { Settings } from './settings.ts';
import { SqliteChatPersistence, type Store } from './store.ts';

/** Süreç içi bağlantıda servis JWT'si yoktur; istemcinin zorunlu imzalayıcısı yer tutucudur. */
const LOCAL_SIGNER = { kid: 'kisisel', sign: async () => 'kisisel' } as const;

export const SOURCE_USER_AGENT = 'EDA-Hukuk-Kisisel/1.0 (yerel kurulum)';

/** Süreç içi yargi-mcp'ye bağlanan, tembel ve yeniden denenebilir istemci sağlayıcısı. */
export function inProcessMcp(
  logger: EdaLogger,
  transport?: InProcessYargiOptions['transport'],
): McpClientProvider {
  const yargi = createInProcessYargi({
    logger,
    userAgent: SOURCE_USER_AGENT,
    ...(transport === undefined ? {} : { transport }),
  });
  let pending: ReturnType<McpClientProvider> | null = null;
  return () => {
    pending ??= createYargiMcpClient({
      url: yargi.url,
      audience: 'yargi-mcp',
      signer: LOCAL_SIGNER,
      fetch: (input, init) => yargi.fetch(input, init),
    }).catch((err: unknown) => {
      pending = null;
      logger.warn({
        event: 'mcp.connect_failed',
        errorType: err instanceof Error ? err.name : 'unknown',
      });
      throw new SourceError('SOURCE_UNAVAILABLE');
    });
    return pending;
  };
}

export function sourceBackend(mcp: McpClientProvider): SourceBackend {
  return {
    searchDecisions: async (...a) => createMcpBackend(await mcp()).searchDecisions(...a),
    getDecision: async (...a) => createMcpBackend(await mcp()).getDecision(...a),
    searchLegislation: async (...a) => createMcpBackend(await mcp()).searchLegislation(...a),
    getLegislationArticles: async (...a) =>
      createMcpBackend(await mcp()).getLegislationArticles(...a),
  };
}

/**
 * Tek kullanıcılı kurulumun sınırları. Kurumsal sürümün sıkı değerleri (dakikada 3 arama, turda 1
 * arama ve 2 getirme) büro içinde adil paylaşım içindir; kişiselde paylaşılan kimse yok. Resmî portala
 * giden isteklerin hızı bunlardan bağımsız olarak yargi-mcp kaynak kovasıyla sınırlıdır (Bedesten için
 * 3,5 sn'de bir istek, aynı anda en çok 2; 429 gelince bekleme) ve DEĞİŞMEDİ: site sınırı korunur.
 */
export const PERSONAL_LIMITS = {
  /** Karar Arşivi ekranı ve MCP `karar_ara`: dakikada canlı arama (kova dakikada ~17'ye izin verir). */
  livePerMin: 10,
  /** Bir sohbet turunda modelin canlı arama ve karar/madde getirme hakkı. */
  turn: { liveSearches: 2, liveFetches: 4 },
} as const;

/** Karar Arşivi, Mevzuat ve Künye Kontrolü (MCP araçları bunları kullanır); kaynak aynı yargi-mcp. */
export function createResearch(
  mcp: McpClientProvider,
  uuid: () => string,
): { research: ResearchDeps; kunye: KunyeChecker } {
  return {
    research: buildResearchDeps(createMcpLiveSource(mcp), {
      uuid,
      quota: new LiveQuota(PERSONAL_LIMITS.livePerMin),
    }),
    kunye: new KunyeChecker(mcp),
  };
}

export interface ChatSetup {
  readonly store: Store;
  readonly settings: Settings;
  readonly logger: EdaLogger;
  readonly backend: SourceBackend;
  readonly uuid: () => string;
  /** Yalnız testler: `{ edaEnv: 'test', mockLlm: true }` (kişisel ortamda mock yasaktır). */
  readonly gateEnv?: GateEnv;
  /** Sohbet ekleri (yerel depo); verilmezse ekli tur reddedilir. */
  readonly attachments?: ChatAttachments;
  /** KVKK maskeleme sözlüğü (dava klasörlerindeki taraf adları); verilmezse boş sözlük. */
  readonly dictionary?: DictionaryProvider;
}

export function createChatDeps(s: ChatSetup): ChatDeps {
  const pseudonymKey = s.settings.pseudonymKey();
  const env: GateEnv = s.gateEnv ?? { edaEnv: 'personal', mockLlm: false, devRealLlm: null };
  const mock = env.mockLlm;
  return {
    gateway: createGateway({
      catalog: AiCatalog.parse(AI_CATALOG_SEED),
      env,
      secrets: { deepseekApiKey: null, anthropicApiKey: null, pseudonymKey },
      loadFixture: loadBundledFixture,
    }),
    backend: s.backend,
    persistence: new SqliteChatPersistence(s.store),
    ...(s.attachments === undefined ? {} : { attachments: s.attachments }),
    ...(s.dictionary === undefined ? {} : { dictionary: s.dictionary }),
    active: new ActiveTurns(),
    pseudonymKey,
    logger: s.logger,
    allowScenarioPrefix: mock,
    // Kişisel kurulum: yalnız karar ve mevzuat araçları; istem süre/belge aracı anmaz.
    profile: 'personal',
    liveLimits: PERSONAL_LIMITS.turn,
    // Anahtar her turda ayardan okunur: değiştirildiğinde yeniden başlatma gerekmez.
    resolveApiKey: async () => {
      const apiKey = s.settings.apiKey();
      return apiKey === null ? { missing: 'own' } : { apiKey, source: 'own' };
    },
    uuid: s.uuid,
  };
}
