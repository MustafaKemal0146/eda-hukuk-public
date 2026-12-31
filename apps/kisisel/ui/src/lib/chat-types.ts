// Sohbet mesaj tipi ve parça okuyucuları (kurumsal web ile aynı akış sözleşmesi, 022 §5). Kalıcı data
// parçaları aynı `type` + `id` ile yerinde güncellenir; geçici `data-pipeline` mesaja yazılmaz.

import { CONFIG_DEFAULTS } from '@eda/contracts/config/defaults';
import type {
  CitationItem,
  EdaDataParts,
  MessageMetadata,
  NoticeData,
  SourceItem,
} from '@eda/contracts/stream';
import { extractAttributedQuotes } from '@eda/legal/kunye';
import type { UIMessage } from 'ai';

export type EdaUIMessage = UIMessage<MessageMetadata, EdaDataParts>;

/**
 * Araçlı turda model her adımda kısa çalışma notu yazabilir; yeni adım (`step-start`) başlayınca
 * önceki metin çalışma notudur, son adımın metni yanıttır.
 */
export function splitMessageText(message: EdaUIMessage): { notes: string[]; answer: string } {
  const notes: string[] = [];
  let pending: string[] = [];
  for (const p of message.parts) {
    if (p.type === 'text') pending.push(p.text);
    else if (p.type === 'step-start' && pending.length > 0) {
      const note = pending.join('').trim();
      if (note !== '') notes.push(note);
      pending = [];
    }
  }
  return { notes, answer: pending.join('') };
}

export function userText(message: EdaUIMessage): string {
  return message.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
}

/** Mesajdaki son `data-sources` parçası (sunucu aynı id ile tur kaynaklarını biriktirir). */
export function messageSources(message: EdaUIMessage): SourceItem[] {
  let found: SourceItem[] = [];
  for (const p of message.parts) if (p.type === 'data-sources') found = p.data.sources;
  return found;
}

export function messageCitations(message: EdaUIMessage): CitationItem[] {
  let found: CitationItem[] = [];
  for (const p of message.parts) if (p.type === 'data-citations') found = p.data.citations;
  return found;
}

export function messageNotices(message: EdaUIMessage): NoticeData[] {
  const out: NoticeData[] = [];
  for (const p of message.parts) if (p.type === 'data-notice') out.push(p.data);
  return out;
}

/** `masking_applied` bildirimindeki maskelenen varlık sayısı; yoksa 0. */
export function maskedCountOf(message: EdaUIMessage): number {
  for (const n of messageNotices(message)) {
    if (n.code !== 'masking_applied') continue;
    const count = n.meta?.count;
    return typeof count === 'number' && Number.isInteger(count) && count > 0 ? count : 0;
  }
  return 0;
}

/** Sohbet geneli `ref` -> kaynak eşlemi: `[K#]` etiketi sohbet boyunca sabittir; son kayıt geçerli. */
export function conversationSources(messages: readonly EdaUIMessage[]): Map<string, SourceItem> {
  const map = new Map<string, SourceItem>();
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    for (const s of messageSources(m)) map.set(s.ref, s);
  }
  return map;
}

/** Bir etiketin künye denetimi sonucu: durum ve (varsa) gerekçe (ör. alıntı uyuşmazlığı). */
export type CitationCheck = Pick<CitationItem, 'status' | 'reason'>;

/** Sohbet geneli `ref` -> künye denetimi eşlemi (son doğrulama geçerli; gerekçe de taşınır). */
export function conversationStatuses(
  messages: readonly EdaUIMessage[],
): Map<string, CitationCheck> {
  const map = new Map<string, CitationCheck>();
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    for (const c of messageCitations(m)) {
      if (c.ref)
        map.set(c.ref, c.reason ? { status: c.status, reason: c.reason } : { status: c.status });
    }
  }
  return map;
}

/**
 * Yanıtlarda bir kaynağa (`[K#]`) atfedilen tırnak içi alıntılar, sohbet boyunca: karar okuyucu bunları
 * metinde arar ve vurgular. Atıf kuralı sunucudaki alıntı denetimiyle aynıdır (aynı eşikler).
 */
export function quotesByRef(messages: readonly EdaUIMessage[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    const quotes = extractAttributedQuotes(splitMessageText(m).answer, {
      minChars: CONFIG_DEFAULTS['citations.quoteMinChars'],
      windowChars: CONFIG_DEFAULTS['citations.quoteAttributionWindowChars'],
    });
    for (const q of quotes) {
      const list = out.get(q.ref) ?? [];
      if (!list.includes(q.quote)) list.push(q.quote);
      out.set(q.ref, list);
    }
  }
  return out;
}

/** Karar kaynağının portal kimliği (`bedesten:1000001`); karar değilse null. */
export function decisionKeyOf(
  source: SourceItem,
): { source: 'bedesten' | 'anayasa' | 'uyusmazlik'; documentId: string } | null {
  if (source.kind !== 'decision' || source.origin !== 'live') return null;
  const at = source.sourceId.indexOf(':');
  const portal = source.sourceId.slice(0, at);
  const documentId = source.sourceId.slice(at + 1);
  if (at <= 0 || documentId === '') return null;
  if (portal !== 'bedesten' && portal !== 'anayasa' && portal !== 'uyusmazlik') return null;
  return { source: portal, documentId };
}
