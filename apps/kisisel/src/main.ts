// E.D.A Hukuk kişisel uygulaması: tek süreç, tek dosya veri (SQLite), yalnız bu bilgisayar (127.0.0.1).
// Çalıştırınca tarayıcıda açılır. Docker, veritabanı sunucusu veya ek servis gerekmez.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@eda/observability/logger';
import { serve } from '@hono/node-server';
import pkg from '../package.json' with { type: 'json' };
import { createKisiselApp } from './app.ts';
import { HOST, loadConfig } from './config/index.ts';
import { createChatDeps, inProcessMcp, sourceBackend } from './deps.ts';
import { createOcr } from './extract/ocr.ts';
import { FileStore } from './files.ts';
import { anthropicKeyVerifier, Settings } from './settings.ts';
import { SqliteChatPersistence, Store } from './store.ts';

const config = loadConfig();
const logger = createLogger({ service: 'eda-kisisel' });
const store = Store.open(config.dataDir);
const settings = new Settings(store);
const uuid = () => crypto.randomUUID();
const files = new FileStore(store);
// Yarım kalmış yüklemeler ve hiç mesaj yazılmamış sohbetler (bir günden eski) temizlenir.
files.pruneUnbound();
new SqliteChatPersistence(store).pruneEmpty();
const ocr = createOcr({ dataDir: config.dataDir, logger });
const chat = createChatDeps({
  store,
  settings,
  logger,
  backend: sourceBackend(inProcessMcp(logger)),
  attachments: files,
  uuid,
});

const uiDir = fileURLToPath(new URL('../ui/out/', import.meta.url));
const app = createKisiselApp({
  port: config.port,
  chat,
  settings,
  verifyKey: anthropicKeyVerifier(),
  logger,
  version: pkg.version,
  dataDir: config.dataDir,
  files,
  ocr,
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

const shutdown = () => {
  server.close();
  void ocr.close().finally(() => {
    store.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
