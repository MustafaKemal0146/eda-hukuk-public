// Yerel MCP sunucusunun araçları (yalnız `EDA_ENV=personal`). Her araç uygulamanın mevcut
// servislerini çağırır: sohbet turu (maskeleme, veri sınıfı kapısı ve kullanıcının kendi API
// anahtarı aynen), Karar Arşivi, Mevzuat ve Künye Kontrolü. Araçlar yazma yapmaz; tek istisna
// `hukuk_sor`un kullanıcının sohbet geçmişine "MCP" sohbeti olarak kaydolmasıdır (uygulamada görünür).
import type { SearchCourtType } from '@eda/contracts/enums';
import { AppError } from '@eda/contracts/errors';
import { scopeToRequest } from '@eda/contracts/scope';
import type { ChatTurnRequest } from '@eda/contracts/stream';
import type { ChatActor } from '../chat/persistence.ts';
import { type ChatDeps, runTurn } from '../chat/turn.ts';
import type { KunyeCheckRouteDeps } from '../routes/kunye-checks.ts';
import type { ResearchDeps } from '../services/research.ts';

export interface McpToolDeps {
  /** Araçların adına çalıştığı yerel kullanıcı ve bürosu. */
  readonly actor: () => Promise<ChatActor>;
  readonly chat?: ChatDeps;
  readonly research?: ResearchDeps;
  readonly kunyeChecks?: KunyeCheckRouteDeps;
  readonly uuid: () => string;
  readonly now: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Araç hatası: MCP istemcisine `isError` ile döner; ayrıntı (yığın, iç kimlik) taşımaz. */
export class McpToolError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const KARAR_METNI_AZAMI = 60_000;
const KUNYE_BEKLEME_MS = 90_000;
const ISTANBUL_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' });

/** Uygulama hatalarını kullanıcının anlayacağı Türkçe iletiye çevirir. */
export function toToolError(err: unknown): McpToolError {
  if (err instanceof McpToolError) return err;
  if (err instanceof AppError) {
    const messages: Record<string, string> = {
      AI_POLICY_NO_PROVIDER:
        'Yapay zekâ anahtarı tanımlı değil. Uygulamada Ayarlar > Yapay zekâ bölümünden Anthropic API anahtarınızı girin.',
      SOURCE_PII_BLOCKED:
        'Sorguda kişisel veri (ad, T.C. kimlik no vb.) var; resmî kaynaklara gönderilmedi. Kişisel bilgileri çıkarıp yeniden deneyin.',
      SOURCE_RATE_LIMITED: 'Resmî kaynak şu an yoğun. Biraz sonra yeniden deneyin.',
      SOURCE_NOT_IN_COVERAGE: 'Bu arama canlı kaynakların kapsamı dışında.',
      VALIDATION_RESOURCE_NOT_FOUND: 'Kayıt bulunamadı.',
      VALIDATION_FAILED: 'Girdi geçersiz.',
      CHAT_STREAM_IN_PROGRESS: 'Bu sohbette yanıt hâlâ üretiliyor; bitince yeniden deneyin.',
      CHAT_CONVERSATION_NOT_FOUND: 'Sohbet bulunamadı.',
    };
    const known = messages[err.code];
    if (known !== undefined) return new McpToolError(err.code, known);
    if (err.code.startsWith('SOURCE_')) {
      return new McpToolError(
        err.code,
        'Resmî kaynağa şu an ulaşılamıyor. Biraz sonra yeniden deneyin.',
      );
    }
    return new McpToolError(err.code, 'İşlem tamamlanamadı.');
  }
  return new McpToolError('INTERNAL', 'Beklenmeyen bir hata oluştu.');
}

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new McpToolError('UNAVAILABLE', `${what} bu kurulumda etkin değil.`);
  }
  return value;
}

/** UI mesaj akışını (SSE) okur: metin, son atıf listesi ve akış içi hata. */
export async function readTurnStream(
  res: Response,
): Promise<{ text: string; error: string | null; citations: unknown }> {
  if (res.body === null) return { text: '', error: null, citations: null };
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  let text = '';
  let error: string | null = null;
  let citations: unknown = null;
  const handle = (line: string) => {
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (payload === '' || payload === '[DONE]') return;
    let part: { type?: string; delta?: string; errorText?: string; data?: unknown };
    try {
      part = JSON.parse(payload);
    } catch {
      return;
    }
    if (part.type === 'text-delta' && typeof part.delta === 'string') text += part.delta;
    else if (part.type === 'error' && typeof part.errorText === 'string') error = part.errorText;
    else if (part.type === 'data-citations') citations = part.data;
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += value;
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      handle(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      nl = buf.indexOf('\n');
    }
  }
  handle(buf);
  return { text, error, citations };
}

export interface HukukSorInput {
  soru: string;
  derin?: boolean | undefined;
  sohbet_id?: string | undefined;
}

export async function hukukSor(deps: McpToolDeps, input: HukukSorInput) {
  const chat = need(deps.chat, 'Sohbet');
  const actor = await deps.actor();
  let conversationId = input.sohbet_id;
  const fresh = conversationId === undefined;
  if (conversationId === undefined) {
    conversationId = deps.uuid();
    await chat.persistence.create(actor, conversationId);
  }
  const req: ChatTurnRequest = {
    trigger: 'submit-message',
    message: { id: deps.uuid(), role: 'user', parts: [{ type: 'text', text: input.soru }] },
    regenerateMessageId: null,
    replaceFromMessageId: null,
    alias: input.derin === true ? 'edai-pro' : 'edai-flash',
    mode: 'chat',
    scope: { ...scopeToRequest(null), chamber: null, dateFrom: null, dateTo: null },
    attachments: [],
    mentions: [],
    documentId: null,
    documentBaseVersion: null,
    liveSearch: false,
  };
  let res: Response;
  try {
    res = await runTurn(chat, actor, conversationId, req, deps.uuid());
  } catch (err) {
    // Tur hiç başlamadıysa (anahtar yok vb.) yeni açılan boş sohbet geçmişte kalmaz.
    if (fresh) await chat.persistence.remove(actor, conversationId).catch(() => undefined);
    throw err;
  }
  const out = await readTurnStream(res);
  if (out.error !== null && out.text.trim() === '') {
    throw new McpToolError('CHAT_TURN_FAILED', out.error);
  }
  const session = await chat.persistence.load(actor, conversationId);
  const kaynaklar = (session?.sources ?? [])
    .filter((s) => out.text.includes(`[${s.ref}]`))
    .map((s) => ({
      etiket: s.ref,
      tur: s.kind,
      kunye: s.shortKunye,
      baslik: s.title,
      ...(s.url === undefined ? {} : { url: s.url }),
    }));
  return {
    sohbet_id: conversationId,
    yanit: out.text,
    kaynaklar,
    ...(out.error === null ? {} : { uyari: out.error }),
  };
}

export interface KararAraInput {
  sorgu: string;
  mahkemeler?: SearchCourtType[] | undefined;
  baslangic?: string | undefined;
  bitis?: string | undefined;
}

export async function kararAra(deps: McpToolDeps, input: KararAraInput, signal: AbortSignal) {
  const research = need(deps.research, 'Karar Arşivi');
  const first = research.decisions.search({
    query: input.sorgu,
    filters: {
      courtTypes: input.mahkemeler?.length ? input.mahkemeler : null,
      chamberCodes: null,
      dateFrom: input.baslangic ?? null,
      dateTo: input.bitis ?? null,
    },
  });
  const live = first.live.available
    ? await research.decisions.requestLive(first.searchId, false, signal)
    : first;
  return {
    sonuclar: live.items.map((h) => ({
      karar_id: h.decisionId,
      kunye: h.shortKunye,
      mahkeme: h.court,
      daire: h.chamber,
      esas_no: h.esasNo,
      karar_no: h.kararNo,
      tarih: h.decisionDate,
      ozet: h.snippet,
      url: h.url,
    })),
    bos: live.items.length === 0,
    eskimis: live.live.status === 'stale',
  };
}

export async function kararGetir(
  deps: McpToolDeps,
  input: { karar_id: string },
  signal: AbortSignal,
) {
  const research = need(deps.research, 'Karar Arşivi');
  const d = await research.reader.getDecision(input.karar_id, signal);
  const bolumler: { no: number; rol: string; metin: string }[] = [];
  let toplam = 0;
  let kesildi = false;
  for (const meta of d.sections) {
    if (toplam >= KARAR_METNI_AZAMI) {
      kesildi = true;
      break;
    }
    const sec = await research.reader.getSection(input.karar_id, meta.sectionNo, signal);
    const metin = sec.text.slice(0, KARAR_METNI_AZAMI - toplam);
    if (metin.length < sec.text.length) kesildi = true;
    toplam += metin.length;
    bolumler.push({ no: sec.sectionNo, rol: sec.role, metin });
  }
  return {
    karar_id: d.decisionId,
    kunye: d.fullKunye,
    mahkeme: d.court,
    daire: d.chamber,
    esas_no: d.esasNo,
    karar_no: d.kararNo,
    tarih: d.decisionDate,
    url: d.url,
    erisim_tarihi: d.retrievedAt,
    metin_durumu: d.textStatus,
    bolumler,
    ...(kesildi ? { uyari: `Metin ${KARAR_METNI_AZAMI} karakterde kesildi.` } : {}),
  };
}

export async function mevzuatAra(
  deps: McpToolDeps,
  input: { sorgu: string; kanun_no?: string | undefined },
  signal: AbortSignal,
) {
  const research = need(deps.research, 'Mevzuat');
  const r = await research.legislation.search(
    { query: input.sorgu, lawNo: input.kanun_no ?? null, lawType: null, includeRepealed: false },
    signal,
  );
  return { sonuclar: r.items, bos: r.empty };
}

export async function maddeGetir(
  deps: McpToolDeps,
  input: { kanun_no: string; madde_no: string },
  signal: AbortSignal,
) {
  const research = need(deps.research, 'Mevzuat');
  const a = await research.legislation.getArticle(
    input.kanun_no,
    input.madde_no,
    null,
    null,
    signal,
  );
  return {
    kanun_no: a.lawNo,
    kanun_adi: a.lawTitle,
    madde_no: a.articleNo,
    baslik: a.title,
    metin: a.text,
    durum: a.status,
    son_degisiklik: a.lastAmendedDate,
    erisim: a.retrievedAt,
    url: a.sourceUrl,
  };
}

export async function kunyeDogrula(
  deps: McpToolDeps,
  input: { metin: string },
  signal: AbortSignal,
) {
  const kunye = need(deps.kunyeChecks, 'Künye Kontrolü');
  const actor = await deps.actor();
  const checkId = deps.uuid();
  const today = ISTANBUL_DAY.format(deps.now());
  kunye.checker.start(checkId, actor.userId, input.metin, today, deps.now);
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const started = deps.now().getTime();
  for (;;) {
    const view = kunye.checker.get(checkId, actor.userId);
    if (view === null) throw new McpToolError('INTERNAL', 'Kontrol kaydı bulunamadı.');
    if (view.status === 'completed' || view.status === 'failed') {
      return {
        durum: view.status,
        ozet: {
          farkli_kunye: view.summary.distinct,
          dogrulanan: view.summary.verified,
          dikkat: view.summary.attention,
          kontrol_edilemeyen: view.summary.notChecked,
        },
        sonuclar: view.results.map((r) => ({
          metindeki: r.raw,
          tur: r.kind,
          durum: r.status,
          neden: r.reason,
          dogru_kunye: r.kunye,
          en_yakin: r.nearMiss,
          url: r.url,
        })),
      };
    }
    if (signal.aborted) throw new McpToolError('ABORTED', 'İstek iptal edildi.');
    if (deps.now().getTime() - started > KUNYE_BEKLEME_MS) {
      throw new McpToolError(
        'TIMEOUT',
        'Künye kontrolü süre sınırında bitmedi; daha kısa metinle deneyin.',
      );
    }
    await sleep(500);
  }
}
