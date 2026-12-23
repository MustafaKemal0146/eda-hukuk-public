// Kişisel uygulamanın HTTP yüzeyi (Hono). Tek kullanıcı, yalnız 127.0.0.1: hesap, oturum ve büro yoktur.
// Koruma iki katmandır: (1) Host başlığı yalnız localhost/127.0.0.1 (DNS yeniden bağlama saldırısına karşı),
// (2) durum değiştiren her istekte Origin uygulamanın kendi adresi olmalı (başka sitenin tarayıcı
// üzerinden istek atmasına karşı). Arayüz aynı süreçten statik dosya olarak sunulur.
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { type ChatDeps, runTurn, stopTurn } from '@eda/assistant/chat/turn';
import { AppError, fieldIssueOf, httpStatusOf, toEnvelope } from '@eda/contracts/errors';
import { ChatStopRequest, ChatTurnRequest } from '@eda/contracts/stream';
import type { EdaLogger } from '@eda/observability/logger';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { type KeyVerifier, Settings } from './settings.ts';

export const ACTOR = { orgId: 'kisisel', userId: 'kisisel' } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_JSON_BYTES = 1024 * 1024;

export interface KisiselAppDeps {
  readonly port: number;
  readonly chat: ChatDeps;
  readonly settings: Settings;
  readonly verifyKey: KeyVerifier;
  readonly logger: EdaLogger;
  readonly version: string;
  /** Derlenmiş arayüzün klasörü (`ui/out`); yoksa yalnız API sunulur. */
  readonly uiDir?: string | null;
  readonly uuid: () => string;
}

function allowedHosts(port: number): Set<string> {
  return new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
}

async function parseJson<S extends z.ZodType>(schema: S, req: Request): Promise<z.infer<S>> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > MAX_JSON_BYTES)
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'body', issue: 'too_long' }] });
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'body', issue: 'invalid_type' }] });
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new AppError('VALIDATION_FAILED', {
      fields: r.error.issues.slice(0, 20).map((i) => ({
        path: ['body', ...i.path.map(String)].join('.'),
        issue: fieldIssueOf(i),
      })),
    });
  }
  return r.data;
}

function conversationId(c: Context): string {
  const id = c.req.param('id') ?? '';
  if (!UUID.test(id)) throw new AppError('CHAT_CONVERSATION_NOT_FOUND');
  return id;
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

export function createKisiselApp(deps: KisiselAppDeps): Hono {
  const app = new Hono();
  const hosts = allowedHosts(deps.port);
  const origins = new Set([...hosts].map((h) => `http://${h}`));

  app.use('*', async (c, next) => {
    // Node sunucusu istek URL'sini Host başlığından kurar; ikisi aynı değerdir.
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    if (!hosts.has(host)) return c.text('Yalnız bu bilgisayardan erişilebilir.', 421);
    const method = c.req.method;
    if (method !== 'GET' && method !== 'HEAD') {
      const origin = c.req.header('origin');
      if (origin === undefined || !origins.has(origin)) {
        deps.logger.warn({ event: 'http.origin_rejected' });
        return c.json(
          toEnvelope(new AppError('AUTH_FORBIDDEN', { reason: 'origin_mismatch' }), deps.uuid()),
          403,
        );
      }
    }
    await next();
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) c.header(k, v);
  });

  app.onError((err, c) => {
    const requestId = deps.uuid();
    if (err instanceof AppError) {
      const status = httpStatusOf(err.code) ?? 500;
      return c.json(toEnvelope(err, requestId), status as 400);
    }
    deps.logger.error({ event: 'http.unhandled', errorType: err.name, requestId });
    return c.json(toEnvelope(new AppError('INTERNAL_ERROR'), requestId), 500);
  });

  // ---- durum ve ayarlar
  app.get('/api/durum', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ surum: deps.version, anahtar: deps.settings.keyStatus() });
  });

  app.put('/api/ayarlar/anahtar', async (c) => {
    const body = await parseJson(
      z.strictObject({ apiKey: z.string().trim().min(1).max(300) }),
      c.req.raw,
    );
    if (!Settings.validFormat(body.apiKey)) {
      return c.json({ ok: false, neden: 'bicim' }, 422);
    }
    const check = await deps.verifyKey(body.apiKey);
    if (check === 'invalid') return c.json({ ok: false, neden: 'gecersiz' }, 422);
    // Sağlayıcıya ulaşılamıyorsa (çevrimdışı) anahtar yine kaydedilir; ilk soruda doğrulanır.
    deps.settings.setApiKey(body.apiKey);
    deps.logger.info({ event: 'settings.api_key_saved', verified: check === 'ok' });
    return c.json({ ok: true, dogrulandi: check === 'ok', anahtar: deps.settings.keyStatus() });
  });

  app.delete('/api/ayarlar/anahtar', (c) => {
    deps.settings.clearApiKey();
    return c.json({ ok: true, anahtar: deps.settings.keyStatus() });
  });

  // ---- sohbetler
  const chat = deps.chat;
  app.post('/api/sohbetler', async (c) => {
    const id = deps.uuid();
    await chat.persistence.create(ACTOR, id);
    return c.json({ id }, 201);
  });

  app.get('/api/sohbetler', async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ items: await chat.persistence.list(ACTOR) });
  });

  app.get('/api/sohbetler/:id', async (c) => {
    const id = conversationId(c);
    const s = await chat.persistence.load(ACTOR, id);
    if (!s) throw new AppError('CHAT_CONVERSATION_NOT_FOUND');
    c.header('Cache-Control', 'no-store');
    return c.json({ id: s.id, title: s.title, messages: s.ui, sources: s.sources });
  });

  app.delete('/api/sohbetler/:id', async (c) => {
    const id = conversationId(c);
    const r = await chat.persistence.remove(ACTOR, id);
    if (r !== 'deleted') throw new AppError('CHAT_CONVERSATION_NOT_FOUND');
    return c.body(null, 204);
  });

  app.post('/api/sohbetler/:id/mesajlar', async (c) => {
    const id = conversationId(c);
    const req = await parseJson(ChatTurnRequest, c.req.raw);
    return runTurn(chat, ACTOR, id, req, deps.uuid());
  });

  app.post('/api/sohbetler/:id/durdur', async (c) => {
    const id = conversationId(c);
    const body = await parseJson(ChatStopRequest, c.req.raw);
    stopTurn(chat, id, body.messageId);
    return c.body(null, 204);
  });

  app.all('/api/*', () => {
    throw new AppError('VALIDATION_RESOURCE_NOT_FOUND');
  });

  // ---- arayüz (statik dışa aktarım)
  const uiDir = deps.uiDir ?? null;
  if (uiDir !== null) {
    const root = normalize(uiDir) + sep;
    const send = async (c: Context, file: string) => {
      const body = await readFile(file);
      c.header('Content-Type', CONTENT_TYPES[extname(file)] ?? 'application/octet-stream');
      c.header(
        'Cache-Control',
        file.includes(`${sep}_next${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
      );
      return c.body(body);
    };
    app.get('*', async (c) => {
      const path = decodeURIComponent(new URL(c.req.url).pathname);
      const candidates = [path, `${path}.html`, join(path, 'index.html')];
      for (const p of candidates) {
        const file = normalize(join(uiDir, p));
        if (!file.startsWith(root) && file !== normalize(uiDir)) continue;
        try {
          if ((await stat(file)).isFile()) return await send(c, file);
        } catch {
          // sonraki aday
        }
      }
      // Tek sayfa uygulaması: bilinmeyen yol ana sayfaya düşer.
      return send(c, join(uiDir, 'index.html'));
    });
  }

  return app;
}
