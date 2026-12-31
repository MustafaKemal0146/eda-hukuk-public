// E.D.A Hukuk kişisel uygulaması: tek süreç, tek dosya veri (SQLite), yalnız bu bilgisayar (127.0.0.1).
// Çalıştırınca tarayıcıda açılır. Docker, veritabanı sunucusu veya ek servis gerekmez.
//
//   node src/main.ts          uygulama (arayüz + yerel API + MCP HTTP ucu)
//   node src/main.ts --mcp    yalnız MCP, stdio üzerinden (Claude Desktop / Claude Code `command` ile)
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isSea as isSeaBuild } from 'node:sea';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@eda/observability/logger';
import { serve } from '@hono/node-server';
import pkg from '../package.json' with { type: 'json' };
import { ACTOR, createKisiselApp } from './app.ts';
import { archivingBackend, DecisionArchive } from './archive.ts';
import { Backup } from './backup.ts';
import { CaseStore } from './cases.ts';
import { HOST, loadConfig } from './config/index.ts';
import { createChatDeps, createResearch, inProcessMcp, sourceBackend } from './deps.ts';
import { DocumentStore } from './documents.ts';
import { createOcr } from './extract/ocr.ts';
import { FileStore } from './files.ts';
import { createEdaMcpHandler, serveEdaStdio } from './mcp/server.ts';
import type { McpToolDeps } from './mcp/tools.ts';
import { packagedRuntime } from './runtime.ts';
import { anthropicKeyVerifier, Settings } from './settings.ts';
import { SqliteChatPersistence, Store } from './store.ts';
import { PythonUdfEngine } from './udf/python-engine.ts';

const stdioMode = process.argv.includes('--mcp');
const config = loadConfig();
// stdio kipinde stdout MCP protokolüne ayrılır: günlük yalnız stderr'e yazılır.
const logger = createLogger({
  service: 'eda-kisisel',
  ...(stdioMode ? { destination: process.stderr } : {}),
});
const store = Store.open(config.dataDir);
const settings = new Settings(store);
const uuid = () => crypto.randomUUID();
const files = new FileStore(store);
const documents = new DocumentStore(store);
const backup = new Backup(store, config.dataDir);
const mcp = inProcessMcp(logger);
const archive = new DecisionArchive(store);
const cases = new CaseStore(store);
const backend = archivingBackend(sourceBackend(mcp), archive);
const chat = createChatDeps({
  store,
  settings,
  logger,
  backend,
  attachments: files,
  dictionary: cases.dictionary(),
  uuid,
});
const { research, kunye } = createResearch(mcp, uuid);
const toolDeps: McpToolDeps = {
  actor: async () => ACTOR,
  chat,
  research,
  kunye,
  uuid,
  now: () => new Date(),
};
const onerror = (err: Error) => logger.warn({ event: 'mcp.error', errorType: err.name });
// Tek dosya pakette (Node SEA) yürütülebilirin kendisi MCP stdio komutudur; kaynaktan çalışırken node + betik.
const stdioCommand = (): { command: string; args: string[] } =>
  isSeaBuild()
    ? { command: process.execPath, args: ['--mcp'] }
    : { command: process.execPath, args: [fileURLToPath(import.meta.url), '--mcp'] };

if (stdioMode) {
  const handle = serveEdaStdio(toolDeps, { version: pkg.version, onerror });
  const stop = () => {
    void handle.close().finally(() => {
      store.close();
      process.exit(0);
    });
  };
  process.stdin.on('end', stop);
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} else {
  runApp();
}

function runApp(): void {
  // Yarım kalmış yüklemeler ve hiç mesaj yazılmamış sohbetler (bir günden eski) temizlenir.
  files.pruneUnbound();
  new SqliteChatPersistence(store).pruneEmpty();
  backup.cleanup();
  // Paketlenmiş sürümde arayüz, UDF betikleri ve OCR çekirdeği gömülü yükten açılır.
  const packaged = packagedRuntime(config.dataDir, pkg.version);
  const ocr = createOcr({
    dataDir: config.dataDir,
    logger,
    ...(packaged ? { loadTesseract: packaged.loadTesseract } : {}),
  });
  const uiDir = packaged?.uiDir ?? fileURLToPath(new URL('../ui/out/', import.meta.url));
  const app = createKisiselApp({
    port: config.port,
    chat,
    settings,
    verifyKey: anthropicKeyVerifier(),
    logger,
    version: pkg.version,
    dataDir: config.dataDir,
    files,
    documents,
    backup,
    archive,
    cases,
    udf: new PythonUdfEngine({
      dataDir: config.dataDir,
      ...config.udf,
      ...(packaged ? packaged.udf : {}),
      logger,
    }),

    ocr,
    mcp: {
      handler: createEdaMcpHandler(toolDeps, { version: pkg.version, onerror }),
      stdio: stdioCommand(),
    },
    uiDir: existsSync(uiDir) ? uiDir : null,
    uuid,
  });

  const url = `http://localhost:${config.port}`;
  const server = serve({ fetch: app.fetch, hostname: HOST, port: config.port }, () => {
    process.stdout.write(`\nE.D.A Hukuk çalışıyor: ${url}\nKapatmak için Ctrl+C.\n\n`);
    if (config.openBrowser) openBrowser(url);
  });
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      process.stderr.write(
        `Port ${config.port} kullanımda. E.D.A Hukuk zaten açık olabilir: ${url}\nBaşka port için: EDA_PORT=8791\n`,
      );
      process.exit(1);
    }
    throw err;
  });

  const shutdown = () => {
    server.close();
    void ocr.close().finally(() => {
      store.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function openBrowser(target: string): void {
  const cmd =
    process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', target] : [target];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true })
      .on('error', () => undefined)
      .unref();
  } catch {
    // Tarayıcı açılamazsa adres zaten ekranda.
  }
}
