// Geliştirme deneme sunucusu: gerçek API anahtarı ve internet olmadan arayüzü denemek ve ekran
// görüntüsü almak için. Yapay zekâ yerine paketli örnek senaryo (mock), resmî kaynaklar yerine
// SENTETİK karar ve madde metni kullanılır; arayüz "Simülasyon" şeridini gösterir. Dağıtıma girmez.
//
// Kullanım: node scripts/demo.ts [port] (varsayılan 8799). Veriler geçici klasördedir.
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SourceBackend } from '@eda/ai';
import { createLogger } from '@eda/observability/logger';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { ACTOR, createKisiselApp } from '../src/app.ts';
import { archivingBackend, DecisionArchive } from '../src/archive.ts';
import { Backup } from '../src/backup.ts';
import { CaseStore } from '../src/cases.ts';
import { loadConfig } from '../src/config/index.ts';
import { createChatDeps } from '../src/deps.ts';
import { DocumentStore } from '../src/documents.ts';
import { createOcr } from '../src/extract/ocr.ts';
import { FileStore } from '../src/files.ts';
import { createEdaMcpHandler } from '../src/mcp/server.ts';
import { Settings } from '../src/settings.ts';
import { Store } from '../src/store.ts';
import { PythonUdfEngine } from '../src/udf/python-engine.ts';

const port = Number(process.argv[2] ?? 8799);
const SCENARIO = '/senaryo chat_tool_search_personal ';

const backend: SourceBackend = {
  searchDecisions: async () => ({
    results: [
      {
        source: 'bedesten',
        document_id: '1000001',
        court_type: 'yargitay',
        court: 'Yargıtay',
        chamber: '3. Hukuk Dairesi',
        esas_no: '2024/1234',
        karar_no: '2025/5678',
        decision_date: '2025-03-12',
        title: 'Tahliye taahhüdü (sentetik örnek)',
        snippet: 'Taahhüdün kiralananın tesliminden sonra verildiği…',
        url: 'https://mevzuat.adalet.gov.tr/ictihat/1000001',
        retrieved_at: '2026-12-23',
      },
    ],
    hasMore: false,
    stale: false,
  }),
  getDecision: async () => ({
    source: 'bedesten',
    document_id: '1000001',
    court_type: 'yargitay',
    court: 'Yargıtay',
    chamber: '3. Hukuk Dairesi',
    esas_no: '2024/1234',
    karar_no: '2025/5678',
    decision_date: '2025-03-12',
    title: 'Tahliye taahhüdü (sentetik örnek)',
    snippet: null,
    url: 'https://mevzuat.adalet.gov.tr/ictihat/1000001',
    retrieved_at: '2026-12-23',
    text_status: 'ok',
    total_sections: 1,
    sections: [
      {
        no: 1,
        role: 'gerekce',
        chars: 420,
        markdown:
          'SENTETİK ÖRNEK METİN. Davalı kiracı, tahliye taahhüdünün kira sözleşmesiyle aynı gün, kiralanan teslim edilmeden önce alındığını ileri sürmüştür. Taahhüdün teslimden önce alındığı iddiası, bunu ileri süren tarafa ispat yükü getirir. Dosyada bu iddia ispatlanamadığından taahhüt geçerli kabul edilmiştir.',
      },
    ],
  }),
  searchLegislation: async () => ({ results: [] }),
  getLegislationArticles: async () => ({
    law_no: '6098',
    law_name: 'Türk Borçlar Kanunu',
    url: 'https://www.mevzuat.gov.tr/MevzuatMetin/1.5.6098.pdf',
    retrieved_at: '2026-12-23',
    last_amended_at: null,
    articles: [
      {
        article_no: '352',
        heading: 'Kiracıdan kaynaklanan sebepler / Yazılı tahliye taahhüdü',
        markdown:
          'Kiracı, kiralananın teslim edilmesinden sonra, konut ve çatılı işyeri kiralarında kiralananı belli bir tarihte boşaltmayı yazılı olarak üstlendiği hâlde boşaltmamışsa kiraya veren, kira sözleşmesini bu tarihten başlayarak bir ay içinde icraya başvurmak veya dava açmak suretiyle sona erdirebilir.',
        repealed: false,
      },
    ],
  }),
};

const logger = createLogger({ service: 'kisisel-demo', destination: { write: () => undefined } });
const dataDir = mkdtempSync(join(tmpdir(), 'eda-kisisel-demo-'));
const store = Store.open(dataDir);
const settings = new Settings(store);
const uuid = () => crypto.randomUUID();
const files = new FileStore(store);
const documents = new DocumentStore(store);
const backup = new Backup(store, dataDir);
const archive = new DecisionArchive(store);
const cases = new CaseStore(store);
// Resim okuma gerçektir (dil verisi ilk kullanımda indirilir); yalnız yapay zekâ ve kaynaklar sahte.
const ocr = createOcr({ dataDir, logger });
const chat = createChatDeps({
  store,
  settings,
  logger,
  backend: archivingBackend(backend, archive),
  attachments: files,
  dictionary: cases.dictionary(),
  uuid,
  gateEnv: { edaEnv: 'development', mockLlm: true, devRealLlm: null },
});
const uiDir = fileURLToPath(new URL('../ui/out/', import.meta.url));
const app = createKisiselApp({
  port,
  chat,
  settings,
  verifyKey: async () => 'ok',
  logger,
  version: '0.0.0-deneme',
  dataDir,
  files,
  documents,
  backup,
  archive,
  cases,
  udf: new PythonUdfEngine({ dataDir, ...loadConfig().udf, logger }),

  ocr,
  // MCP: yalnız hukuk_sor (simülasyon); karar/mevzuat araçları deneme sunucusunda kapalı.
  mcp: {
    handler: createEdaMcpHandler(
      { actor: async () => ACTOR, chat, uuid, now: () => new Date() },
      { version: '0.0.0-deneme' },
    ),
    stdio: {
      command: process.execPath,
      args: [fileURLToPath(new URL('../src/main.ts', import.meta.url)), '--mcp'],
    },
  },
  uiDir: existsSync(uiDir) ? uiDir : null,
  uuid,
});

// Her yeni mesaja örnek senaryo öneki eklenir (önek kayda ve ekrana yazılmaz).
const demo = new Hono();
demo.post('/api/sohbetler/:id/mesajlar', async (c) => {
  const body = (await c.req.json()) as { message?: { parts?: { type: string; text?: string }[] } };
  for (const p of body.message?.parts ?? []) {
    if (p.type === 'text' && typeof p.text === 'string') p.text = SCENARIO + p.text;
  }
  return app.fetch(new Request(c.req.raw, { body: JSON.stringify(body) }));
});
demo.all('*', (c) => app.fetch(c.req.raw));

serve({ fetch: demo.fetch, hostname: '127.0.0.1', port }, () => {
  process.stdout.write(`Deneme sunucusu (simülasyon): http://localhost:${port}\n`);
});
