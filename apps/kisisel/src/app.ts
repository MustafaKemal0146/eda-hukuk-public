// Kişisel uygulamanın HTTP yüzeyi (Hono). Tek kullanıcı, yalnız 127.0.0.1: hesap, oturum ve büro yoktur.
// Koruma iki katmandır: (1) Host başlığı yalnız localhost/127.0.0.1 (DNS yeniden bağlama saldırısına karşı),
// (2) durum değiştiren istekte tarayıcı başka bir siteden geldiğini söylüyorsa red (CSRF'e karşı):
// `Origin` varsa uygulamanın kendi adresi, `Sec-Fetch-Site` varsa `same-origin`/`none` olmalı. Tarayıcı
// siteler arası istekte bu başlıklardan en az birini her zaman yazar; aynı kökenli PUT/DELETE'te Origin
// yazmayabilir (Chromium), bu yüzden yalnız Origin'e dayanılmaz. İkisi de yoksa istek tarayıcı dışı
// yerel bir istemcidendir (curl, MCP istemcisi). Arayüz aynı süreçten statik dosya olarak sunulur.
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { SourceError } from '@eda/ai';
import { type ChatDeps, runTurn, stopTurn } from '@eda/assistant/chat/turn';
import { AppError, fieldIssueOf, httpStatusOf, toEnvelope } from '@eda/contracts/errors';
import { ChatStopRequest, ChatTurnRequest } from '@eda/contracts/stream';
import { DocAstError } from '@eda/editor/docast';
import type { EdaLogger } from '@eda/observability/logger';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import {
  DECISION_SOURCES,
  type DecisionArchive,
  type DecisionKey,
  DOCUMENT_ID,
  SEARCH_PAGE_SIZE,
} from './archive.ts';
import { BACKUP_MIME, type Backup, MAX_BACKUP_BYTES, RestoreError } from './backup.ts';
import {
  type CaseDetail,
  type CaseStore,
  DATE_KINDS,
  MAX_CASE_TITLE,
  MAX_NAME,
  MAX_NOTE,
  PARTY_KINDS,
  PARTY_SIDES,
} from './cases.ts';
import { cspForHtml, STRICT_CSP } from './csp.ts';
import { type DocumentStore, MAX_TITLE_CHARS } from './documents.ts';
import { contentDisposition, DOCX_MIME, docxOf, UDF_MIME, udfRequestOf } from './export.ts';
import {
  ExtractError,
  type ExtractReason,
  extract,
  MAX_FILE_BYTES,
  type OcrPort,
} from './extract/index.ts';
import { type FileStore, safeName } from './files.ts';
import { bearerMatches, MCP_PATH } from './mcp/route.ts';
import { MCP_MAX_BODY_BYTES } from './mcp/server.ts';
import { precheckDocument } from './precheck.ts';
import { type KeyVerifier, Settings } from './settings.ts';
import {
  PYTHON_DOWNLOAD_URL,
  REQUIRED_PYTHON,
  type UdfEngine,
  UdfRenderError,
  type UdfStatus,
} from './udf/python-engine.ts';

export const ACTOR = { orgId: 'kisisel', userId: 'kisisel' } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_JSON_BYTES = 1024 * 1024;
/** Dilekçe kaydı: editör sınırı (1,5 MB) + zarf payı. */
const MAX_DOC_JSON_BYTES = 2 * 1024 * 1024;

export interface KisiselAppDeps {
  readonly port: number;
  readonly chat: ChatDeps;
  readonly settings: Settings;
  readonly verifyKey: KeyVerifier;
  readonly logger: EdaLogger;
  readonly version: string;
  /** Verilerin durduğu klasör (arayüzde bilgi olarak gösterilir). */
  readonly dataDir: string;
  /** Derlenmiş arayüzün klasörü (`ui/out`); yoksa yalnız API sunulur. */
  readonly uiDir?: string | null;
  readonly files: FileStore;
  readonly documents: DocumentStore;
  readonly backup: Backup;
  /** Okunan kararların yerel arşivi (tam metin, internetsiz arama). */
  readonly archive: DecisionArchive;
  /** Dava klasörleri (taraflar, elle tarihler, bağlı sohbet/dilekçe). */
  readonly cases: CaseStore;
  /** UYAP (UDF) çıktısı (Python belge motoru; isteğe bağlı). */
  readonly udf: UdfEngine;
  readonly now?: () => Date;
  readonly ocr: OcrPort;
  /** Yerel MCP sunucusu (HTTP işleyici) ve stdio ile başlatma komutu (ayarlarda gösterilir). */
  readonly mcp?: {
    readonly handler: (req: Request) => Promise<Response>;
    readonly stdio: { readonly command: string; readonly args: readonly string[] };
  };
  readonly uuid: () => string;
}

function allowedHosts(port: number): Set<string> {
  return new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
}

async function parseJson<S extends z.ZodType>(
  schema: S,
  req: Request,
  maxBytes = MAX_JSON_BYTES,
): Promise<z.infer<S>> {
  const tooLong = () =>
    new AppError('VALIDATION_FAILED', { fields: [{ path: 'body', issue: 'too_long' }] });
  if (Number(req.headers.get('content-length') ?? '0') > maxBytes) throw tooLong();
  // Content-Length yazılmayan (parçalı) gövde de sınırlanır.
  const text = await req.text();
  if (Buffer.byteLength(text) > maxBytes) throw tooLong();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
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
  // `no-referrer` OLMAZ: tarayıcı o zaman aynı kökenli POST/PUT/DELETE isteklerinde `Origin: null`
  // gönderir ve Origin denetimi uygulamanın kendi isteklerini reddeder (Fetch §3.1 Origin başlığı).
  // `same-origin`: kendi kökenine gerçek Origin, dış sitelere hiçbir yönlendiren bilgisi gitmez.
  'Referrer-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

const CSP = 'Content-Security-Policy';

/** Tarayıcının bildirdiği köken bilgisi uygulamanın kendisi mi (veya tarayıcı dışı istemci mi). */
export function sameSite(
  origin: string | undefined,
  fetchSite: string | undefined,
  origins: ReadonlySet<string>,
): boolean {
  if (origin !== undefined && !origins.has(origin)) return false;
  if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  return true;
}

export function createKisiselApp(deps: KisiselAppDeps): Hono {
  const app = new Hono();
  const hosts = allowedHosts(deps.port);
  const origins = new Set([...hosts].map((h) => `http://${h}`));

  app.use('*', async (c, next) => {
    // Node sunucusu istek URL'sini Host başlığından kurar; ikisi aynı değerdir.
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    if (!hosts.has(host)) return c.text('Yalnız bu bilgisayardan erişilebilir.', 421);
    const method = c.req.method;
    const reads = method === 'GET' || method === 'HEAD';
    // Yazmalar her zaman; veri okuyan API GET'leri (yedek, Word) de başka siteden açılamaz.
    // GET'te Origin yazılmaz, yalnız Sec-Fetch-Site bakılır (adres çubuğundan açılış `none`dır).
    const apiRead = reads && new URL(c.req.url).pathname.startsWith('/api/');
    if (!reads || apiRead) {
      const origin = reads ? undefined : c.req.header('origin');
      if (!sameSite(origin, c.req.header('sec-fetch-site'), origins)) {
        deps.logger.warn({ event: 'http.origin_rejected' });
        return c.json(
          toEnvelope(new AppError('AUTH_FORBIDDEN', { reason: 'origin_mismatch' }), deps.uuid()),
          403,
        );
      }
    }
    await next();
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) c.header(k, v);
    // HTML yanıtı kendi özetli politikasını yazar; diğer her yanıt katı politikayı alır.
    if (!c.res.headers.has(CSP)) c.header(CSP, STRICT_CSP);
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
    return c.json({
      surum: deps.version,
      anahtar: deps.settings.keyStatus(),
      veriKlasoru: deps.dataDir,
    });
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

  // ---- MCP (Claude Desktop, Claude Code vb. istemciler)
  const mcp = deps.mcp;
  if (mcp !== undefined) {
    app.all(MCP_PATH, async (c) => {
      if (!bearerMatches(c.req.header('authorization'), deps.settings.mcpToken())) {
        deps.logger.warn({ event: 'mcp.token_rejected' });
        return c.body(null, 401, { 'WWW-Authenticate': 'Bearer realm="eda-mcp"' });
      }
      const declared = Number(c.req.header('content-length') ?? '0');
      if (Number.isFinite(declared) && declared > MCP_MAX_BODY_BYTES) return c.body(null, 413);
      const res = await mcp.handler(c.req.raw);
      const headers = new Headers(res.headers);
      headers.set('Cache-Control', 'no-store');
      return new Response(res.body, { status: res.status, headers });
    });

    const mcpInfo = (token: string) => ({
      url: `http://127.0.0.1:${deps.port}${MCP_PATH}`,
      anahtar: token,
      stdio: mcp.stdio,
    });
    app.get('/api/mcp', (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(mcpInfo(deps.settings.mcpToken()));
    });
    app.post('/api/mcp/yenile', (c) => {
      deps.logger.info({ event: 'mcp.token_rotated' });
      return c.json(mcpInfo(deps.settings.rotateMcpToken()));
    });
  }

  // ---- ekler (yükleme anında metin çıkarılır; özgün dosya saklanmaz)
  const EXTRACT_STATUS: Record<ExtractReason, { code: string; status: 413 | 415 | 422 | 503 }> = {
    tur: { code: 'FILE_TYPE_NOT_ALLOWED', status: 415 },
    buyuk: { code: 'FILE_TOO_LARGE', status: 413 },
    bozuk: { code: 'FILE_NO_TEXT_LAYER', status: 422 },
    metin_yok: { code: 'FILE_NO_TEXT_LAYER', status: 422 },
    ocr_veri: { code: 'FILE_OCR_UNAVAILABLE', status: 503 },
  };
  const extractFailure = (c: Context, reason: ExtractReason) => {
    const { code, status } = EXTRACT_STATUS[reason];
    return c.json(
      {
        error: { code, reason, message: new ExtractError(reason).message, requestId: deps.uuid() },
      },
      status,
    );
  };

  app.post(
    '/api/ekler',
    bodyLimit({
      maxSize: MAX_FILE_BYTES + 64 * 1024,
      onError: (c) => extractFailure(c, 'buyuk'),
    }),
    async (c) => {
      const form = await c.req.formData().catch(() => null);
      const file = form?.get('dosya');
      if (!(file instanceof File)) {
        throw new AppError('VALIDATION_FAILED', {
          fields: [{ path: 'body.dosya', issue: 'required' }],
        });
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const name = safeName(file.name);
      try {
        const extracted = await extract(bytes, name, deps.ocr);
        const stored = deps.files.add(deps.uuid(), name, bytes.byteLength, extracted);
        // Ek adı ve metni günlüğe yazılmaz (müvekkil verisi).
        deps.logger.info({
          event: 'file.added',
          fileType: stored.fileType,
          chars: stored.chars,
          ocr: stored.ocr,
        });
        return c.json(stored, 201);
      } catch (err) {
        if (err instanceof ExtractError) {
          deps.logger.info({ event: 'file.rejected', reason: err.reason });
          return extractFailure(c, err.reason);
        }
        throw err;
      }
    },
  );

  app.delete('/api/ekler/:id', (c) => {
    const id = c.req.param('id');
    if (!UUID.test(id) || !deps.files.removeUnbound(id)) {
      throw new AppError('FILE_NOT_FOUND');
    }
    return c.body(null, 204);
  });

  // ---- sohbetler
  const chat = deps.chat;
  const ConversationCreate = z.strictObject({ dosyaId: z.uuid().nullish() });
  app.post('/api/sohbetler', async (c) => {
    // Gövde isteğe bağlı (eski istemci gövdesiz açar); JSON gönderildiyse doğrulanır.
    const body = (c.req.header('content-type') ?? '').includes('application/json')
      ? await parseJson(ConversationCreate, c.req.raw)
      : {};
    if (body.dosyaId) deps.cases.get(body.dosyaId); // yoksa CASE_NOT_FOUND
    const id = deps.uuid();
    await chat.persistence.create(ACTOR, id);
    if (body.dosyaId) deps.cases.linkConversation(body.dosyaId, id);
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

  // ---- dilekçeler
  const docs = deps.documents;
  const documentId = (c: Context): string => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new AppError('DOC_NOT_FOUND');
    return id;
  };
  const DocCreate = z.strictObject({
    baslik: z
      .string()
      .max(MAX_TITLE_CHARS * 2)
      .nullish(),
    markdown: z.string().max(200_000).nullish(),
    dosyaId: z.uuid().nullish(),
  });
  const DocUpdate = z.strictObject({
    rev: z.number().int().positive(),
    baslik: z
      .string()
      .max(MAX_TITLE_CHARS * 2)
      .optional(),
    belge: z.unknown().optional(),
  });
  const docBody = (r: ReturnType<DocumentStore['get']>) => ({
    id: r.id,
    baslik: r.title,
    belge: r.doc,
    rev: r.rev,
    guncellendi: r.updatedAt,
  });

  app.get('/api/belgeler', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({
      items: docs.list().map((d) => ({ id: d.id, baslik: d.title, guncellendi: d.updatedAt })),
    });
  });
  app.post('/api/belgeler', async (c) => {
    const body = await parseJson(DocCreate, c.req.raw);
    if (body.dosyaId) deps.cases.get(body.dosyaId); // yoksa CASE_NOT_FOUND
    const r = docs.create(deps.uuid(), {
      title: body.baslik ?? null,
      markdown: body.markdown ?? null,
    });
    if (body.dosyaId) deps.cases.linkDocument(body.dosyaId, r.id);
    deps.logger.info({ event: 'document.created', fromChat: (body.markdown ?? '') !== '' });
    return c.json(docBody(r), 201);
  });
  app.get('/api/belgeler/:id', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(docBody(docs.get(documentId(c))));
  });
  app.put('/api/belgeler/:id', async (c) => {
    const id = documentId(c);
    const body = await parseJson(DocUpdate, c.req.raw, MAX_DOC_JSON_BYTES);
    const r = docs.update(id, {
      rev: body.rev,
      ...(body.baslik !== undefined ? { title: body.baslik } : {}),
      ...(body.belge !== undefined ? { doc: body.belge } : {}),
    });
    return c.json({ rev: r.rev, baslik: r.title, guncellendi: r.updatedAt });
  });
  app.delete('/api/belgeler/:id', (c) => {
    if (!docs.remove(documentId(c))) throw new AppError('DOC_NOT_FOUND');
    return c.body(null, 204);
  });
  app.get('/api/belgeler/:id/word', (c) => {
    const r = docs.get(documentId(c));
    const bytes = docxOf(r);
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': DOCX_MIME,
      'Content-Disposition': contentDisposition(r.title, 'docx'),
      'Cache-Control': 'no-store',
    });
  });

  // ---- Dava klasörleri: taraflar (maskeleme sözlüğü, çıkar çatışması), elle tarihler, bağlı işler.
  // Süre uyarıları kullanıcının gününe göre (Türkiye saati), sunucunun UTC gününe göre değil.
  const today = () =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Istanbul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(deps.now?.() ?? new Date());
  const caseId = (c: Context): string => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new AppError('CASE_NOT_FOUND');
    return id;
  };
  const subId = (c: Context): string => {
    const id = c.req.param('alt') ?? '';
    if (!UUID.test(id))
      throw new AppError('VALIDATION_FAILED', {
        fields: [{ path: 'id', issue: 'invalid_format' }],
      });
    return id;
  };
  const caseBody = (d: CaseDetail) => ({
    id: d.id,
    baslik: d.title,
    mahkeme: d.court,
    esasNo: d.esasNo,
    notlar: d.notes,
    guncellendi: d.updatedAt,
    yakinTarih: d.nextDate,
    taraflar: d.parties,
    tarihler: d.dates,
    sohbetler: d.conversations,
    dilekceler: d.documents,
  });
  const CaseCreate = z.strictObject({
    baslik: z
      .string()
      .max(MAX_CASE_TITLE * 2)
      .nullish(),
    mahkeme: z
      .string()
      .max(MAX_CASE_TITLE * 2)
      .nullish(),
    esasNo: z.string().max(128).nullish(),
  });
  const CaseUpdate = CaseCreate.extend({ notlar: z.string().max(MAX_NOTE).nullish() });
  const PartyCreate = z.strictObject({
    rol: z.enum(PARTY_SIDES),
    tur: z.enum(PARTY_KINDS),
    ad: z
      .string()
      .min(1)
      .max(MAX_NAME * 2),
    tckn: z.string().max(32).nullish(),
    vkn: z.string().max(32).nullish(),
  });
  const DateCreate = z.strictObject({
    baslik: z
      .string()
      .min(1)
      .max(MAX_NAME * 2),
    tarih: z.string().max(10),
    tur: z.enum(DATE_KINDS),
  });
  const DateUpdate = z.strictObject({ tamam: z.boolean() });

  // Gönder öncesi kontrol (Word/UDF'den önce): künye arşivle, alıntı karar metniyle, kalan işaretler.
  app.get('/api/belgeler/:id/kontrol', (c) => {
    const r = docs.get(documentId(c));
    return c.json(precheckDocument(r.doc, deps.archive, today()));
  });

  app.get('/api/dosyalar', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({
      items: deps.cases.list(today()).map((s) => ({
        id: s.id,
        baslik: s.title,
        mahkeme: s.court,
        esasNo: s.esasNo,
        guncellendi: s.updatedAt,
        yakinTarih: s.nextDate,
      })),
    });
  });
  app.post('/api/dosyalar', async (c) => {
    const b = await parseJson(CaseCreate, c.req.raw);
    const d = deps.cases.create(deps.uuid(), {
      title: b.baslik ?? null,
      court: b.mahkeme ?? null,
      esasNo: b.esasNo ?? null,
    });
    deps.logger.info({ event: 'case.created' });
    return c.json(caseBody(d), 201);
  });
  app.get('/api/dosyalar/:id', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(caseBody(deps.cases.get(caseId(c), today())));
  });
  app.put('/api/dosyalar/:id', async (c) => {
    const id = caseId(c);
    const b = await parseJson(CaseUpdate, c.req.raw);
    deps.cases.update(id, {
      ...(b.baslik !== undefined ? { title: b.baslik } : {}),
      ...(b.mahkeme !== undefined ? { court: b.mahkeme } : {}),
      ...(b.esasNo !== undefined ? { esasNo: b.esasNo } : {}),
      ...(b.notlar !== undefined ? { notes: b.notlar } : {}),
    });
    return c.json(caseBody(deps.cases.get(id, today())));
  });
  app.delete('/api/dosyalar/:id', (c) => {
    if (!deps.cases.remove(caseId(c))) throw new AppError('CASE_NOT_FOUND');
    return c.body(null, 204);
  });
  app.post('/api/dosyalar/:id/taraflar', async (c) => {
    const id = caseId(c);
    const b = await parseJson(PartyCreate, c.req.raw);
    const r = deps.cases.addParty(id, deps.uuid(), {
      side: b.rol,
      kind: b.tur,
      name: b.ad,
      tckn: b.tckn ?? null,
      vkn: b.vkn ?? null,
    });
    // Ad ve kimlik numarası günlüğe yazılmaz; yalnız çatışma sayısı.
    deps.logger.info({ event: 'case.party_added', conflicts: r.conflicts.length });
    return c.json({ taraf: r.party, catismalar: r.conflicts }, 201);
  });
  app.delete('/api/dosyalar/:id/taraflar/:alt', (c) => {
    if (!deps.cases.removeParty(caseId(c), subId(c))) throw new AppError('CASE_NOT_FOUND');
    return c.body(null, 204);
  });
  app.post('/api/dosyalar/:id/tarihler', async (c) => {
    const id = caseId(c);
    const b = await parseJson(DateCreate, c.req.raw);
    const d = deps.cases.addDate(id, deps.uuid(), { title: b.baslik, date: b.tarih, kind: b.tur });
    return c.json(d, 201);
  });
  app.put('/api/dosyalar/:id/tarihler/:alt', async (c) => {
    const b = await parseJson(DateUpdate, c.req.raw);
    if (!deps.cases.setDateDone(caseId(c), subId(c), b.tamam)) throw new AppError('CASE_NOT_FOUND');
    return c.body(null, 204);
  });
  app.delete('/api/dosyalar/:id/tarihler/:alt', (c) => {
    if (!deps.cases.removeDate(caseId(c), subId(c))) throw new AppError('CASE_NOT_FOUND');
    return c.body(null, 204);
  });

  // ---- Karar arşivi: okunan kararlar yerelde; arama internetsiz. Arşivde olmayan karar açılırsa bir kez
  // resmî portaldan getirilip arşive yazılır (sohbetin kaynak arka ucu arşivle sarılıdır).
  const decisionKey = (c: Context): DecisionKey => {
    const source = c.req.param('kaynak') as DecisionKey['source'];
    const documentId = c.req.param('id') ?? '';
    if (!DECISION_SOURCES.includes(source) || !DOCUMENT_ID.test(documentId)) {
      throw new AppError('SOURCE_DOCUMENT_NOT_FOUND', { meta: { source: String(source) } });
    }
    return { source, documentId };
  };
  app.get('/api/kararlar', (c) => {
    c.header('Cache-Control', 'no-store');
    const q = c.req.query('q') ?? '';
    const page = Number(c.req.query('sayfa') ?? '1');
    const r = deps.archive.search(q, Number.isFinite(page) ? page : 1);
    return c.json({ toplam: r.total, sayfaBoyu: SEARCH_PAGE_SIZE, items: r.items });
  });
  app.get('/api/kararlar/:kaynak/:id', async (c) => {
    c.header('Cache-Control', 'no-store');
    const key = decisionKey(c);
    const archived = deps.archive.get(key);
    if (archived) return c.json({ karar: archived, arsivde: true });
    try {
      const doc = await deps.chat.backend.getDecision(
        key.source,
        key.documentId,
        null,
        c.req.raw.signal,
      );
      // Sohbetin arka ucu zaten arşive yazar; yine de açıkça yazılır (tekrarı zararsızdır).
      return c.json({ karar: doc, arsivde: deps.archive.put(doc) });
    } catch (err) {
      if (err instanceof SourceError)
        throw new AppError(err.code, { meta: { source: key.source } });
      throw err;
    }
  });
  app.delete('/api/kararlar/:kaynak/:id', (c) => {
    if (!deps.archive.delete(decisionKey(c))) {
      throw new AppError('SOURCE_DOCUMENT_NOT_FOUND', {
        meta: { source: c.req.param('kaynak') ?? '' },
      });
    }
    return c.body(null, 204);
  });

  // ---- UYAP (UDF) çıktısı
  const udfBody = (st: UdfStatus) => ({
    ...st,
    gerekenPython: REQUIRED_PYTHON,
    indirmeAdresi: PYTHON_DOWNLOAD_URL,
  });
  const udfNotReady = (c: Context, st: UdfStatus) => {
    const message =
      st.durum === 'python_yok'
        ? `UYAP çıktısı için Python ${REQUIRED_PYTHON} gerekiyor${st.bulunan ? ` (bu bilgisayarda Python ${st.bulunan} var)` : ''}. Python'u kurup Ayarlar'dan UYAP çıktısını etkinleştirin.`
        : st.durum === 'kuruluyor'
          ? 'UYAP çıktısı kuruluyor; birkaç saniye sonra yeniden deneyin.'
          : st.durum === 'hata'
            ? st.mesaj
            : 'UYAP çıktısı henüz etkin değil. Ayarlar’dan tek tıkla etkinleştirin.';
    return c.json(
      { error: { code: 'EXPORT_FAILED', reason: st.durum, message, requestId: deps.uuid() } },
      503,
    );
  };
  app.get('/api/udf', async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(udfBody(await deps.udf.status()));
  });
  app.post('/api/udf/kur', async (c) => c.json(udfBody(await deps.udf.setup())));
  app.get('/api/belgeler/:id/udf', async (c) => {
    const r = docs.get(documentId(c));
    const st = await deps.udf.status();
    if (st.durum !== 'hazir') return udfNotReady(c, st);
    let request: string;
    try {
      request = udfRequestOf(r, deps.uuid());
    } catch (err) {
      if (err instanceof DocAstError) {
        return c.json(
          {
            error: {
              code: 'EXPORT_FAILED',
              reason: err.issue.code,
              message: err.issue.message,
              requestId: deps.uuid(),
            },
          },
          422,
        );
      }
      throw err;
    }
    try {
      const bytes = await deps.udf.render(request);
      deps.logger.info({ event: 'document.udf_exported', bytes: bytes.byteLength });
      return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
        'Content-Type': UDF_MIME,
        'Content-Disposition': contentDisposition(r.title, 'udf'),
        'Cache-Control': 'no-store',
      });
    } catch (err) {
      if (err instanceof UdfRenderError) {
        deps.logger.warn({ event: 'document.udf_failed', code: err.code });
        return c.json(
          {
            error: {
              code: 'EXPORT_FAILED',
              reason: err.code,
              message: 'UYAP dosyası üretilemedi. Yeniden deneyin; sürerse Word olarak indirin.',
              requestId: deps.uuid(),
            },
          },
          500,
        );
      }
      throw err;
    }
  });

  // ---- yedek
  app.get('/api/yedek', (c) => {
    const bytes = deps.backup.create();
    const day = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
    deps.logger.info({ event: 'backup.created', bytes: bytes.byteLength });
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': BACKUP_MIME,
      'Content-Disposition': `attachment; filename="eda-hukuk-yedek-${day}.db"`,
      'Cache-Control': 'no-store',
    });
  });
  const restoreFailure = (c: Context, reason: RestoreError['reason']) =>
    c.json(
      {
        error: {
          code: reason === 'buyuk' ? 'FILE_TOO_LARGE' : 'FILE_TYPE_NOT_ALLOWED',
          reason,
          message: new RestoreError(reason).message,
          requestId: deps.uuid(),
        },
      },
      reason === 'buyuk' ? 413 : 422,
    );
  app.post(
    '/api/yedek/geri-yukle',
    bodyLimit({
      maxSize: MAX_BACKUP_BYTES + 64 * 1024,
      onError: (c) => restoreFailure(c, 'buyuk'),
    }),
    async (c) => {
      const form = await c.req.formData().catch(() => null);
      const file = form?.get('dosya');
      if (!(file instanceof File)) {
        throw new AppError('VALIDATION_FAILED', {
          fields: [{ path: 'body.dosya', issue: 'required' }],
        });
      }
      try {
        const result = deps.backup.restore(new Uint8Array(await file.arrayBuffer()));
        deps.logger.info({ event: 'backup.restored', ...result });
        return c.json(result);
      } catch (err) {
        if (err instanceof RestoreError) {
          deps.logger.info({ event: 'backup.rejected', reason: err.reason });
          return restoreFailure(c, err.reason);
        }
        throw err;
      }
    },
  );

  app.all('/api/*', () => {
    throw new AppError('VALIDATION_RESOURCE_NOT_FOUND');
  });

  // ---- arayüz (statik dışa aktarım)
  const uiDir = deps.uiDir ?? null;
  if (uiDir !== null) {
    // Sondaki ayırıcı atılır: `…/out/` verilse de kök `…/out/` + tek ayırıcı olur.
    const base = normalize(uiDir).replace(/[\\/]+$/, '');
    const root = base + sep;
    const htmlCsp = new Map<string, { mtimeMs: number; csp: string }>();
    const send = async (c: Context, file: string) => {
      const body = await readFile(file);
      const ext = extname(file);
      c.header('Content-Type', CONTENT_TYPES[ext] ?? 'application/octet-stream');
      if (ext === '.html') {
        const { mtimeMs } = await stat(file);
        let entry = htmlCsp.get(file);
        if (entry?.mtimeMs !== mtimeMs) {
          entry = { mtimeMs, csp: cspForHtml(body.toString('utf8')) };
          htmlCsp.set(file, entry);
        }
        c.header(CSP, entry.csp);
      }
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
        const file = normalize(join(base, p));
        if (!file.startsWith(root)) continue;
        try {
          if ((await stat(file)).isFile()) return await send(c, file);
        } catch {
          // sonraki aday
        }
      }
      // Tek sayfa uygulaması: bilinmeyen yol ana sayfaya düşer.
      return send(c, join(base, 'index.html'));
    });
  }

  return app;
}
