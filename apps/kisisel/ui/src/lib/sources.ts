// Kaynak künyesi metinleri (kurumsal web kataloğuyla aynı ifadeler, 052 §6): portal adı, erişim tarihi,
// künye durumu ve çipin erişilebilir adı. Tarih uydurulmaz; yoksa bölüm düşer.
import type { KunyeStatus } from '@eda/contracts/enums';
import type { CitationItem, SourceItem } from '@eda/contracts/stream';

const PORTALS: Record<string, string> = {
  bedesten: 'UYAP',
  anayasa: 'Anayasa Mahkemesi',
  uyusmazlik: 'Uyuşmazlık Mahkemesi',
  mevzuat: 'Mevzuat Bilgi Sistemi',
};

export const CITATION_STATUS_TEXT: Record<KunyeStatus, string> = {
  pending: 'Doğrulanıyor',
  verified: 'Doğrulandı',
  verified_user_source: 'Eklediğiniz kaynakla doğrulandı',
  out_of_context: 'Bu sohbette getirilmedi',
  out_of_coverage: 'E.D.A. kapsamı dışında',
  source_unavailable: 'Kaynağa şu an ulaşılamıyor',
  not_found: 'Resmî kaynakta bulunamadı',
  attested: 'Avukat beyanı',
};

/** Künyesi sağlam sayılan durumlar; diğerleri sohbet dışına uyarıyla çıkar. */
const SETTLED: ReadonlySet<KunyeStatus> = new Set(['verified', 'verified_user_source', 'attested']);

/** Uyarı metni: çip etiketiyle aynı dil; "Doğrulanıyor" belgede "henüz doğrulanmadı" olur. */
export function citationWarningText(
  status: KunyeStatus,
  reason?: CitationItem['reason'],
): string | null {
  if (SETTLED.has(status)) return null;
  if (status === 'out_of_context' && reason === 'quote_mismatch')
    return 'Alıntı kaynakta bulunamadı';
  if (status === 'pending') return 'Künye henüz doğrulanmadı';
  if (status === 'not_found' && reason === 'not_in_conversation')
    return 'Bu kaynak sohbette getirilmedi';
  return CITATION_STATUS_TEXT[status];
}

/**
 * Bir yanıtın kendi künye denetimi sonuçlarından etiket -> uyarı eşlemi (kopyala ve dilekçeye aktar).
 * Aynı etiket birden çok kez denetlenmişse son sonuç geçerlidir.
 */
export function citationWarnings(citations: readonly CitationItem[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of citations) {
    if (!c.ref) continue;
    const w = citationWarningText(c.status, c.reason);
    if (w) out.set(c.ref, w);
    else out.delete(c.ref);
  }
  return out;
}

/** ISO gün (`YYYY-AA-GG`) → `GG.AA.YYYY`; geçersizse null. */
export function isoToTr(iso: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  return m ? `${m[3]}.${m[2]}.${m[1]}` : null;
}

/** Europe/Istanbul bugünü (ISO), künye çıkarıcının ileri tarih denetimi için. */
export function istanbulToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function portalName(source: Pick<SourceItem, 'portal' | 'origin'>): string {
  if (source.origin === 'user') return 'Eklenen belge';
  return (source.portal && PORTALS[source.portal]) || 'Resmî kaynak';
}

const ISTANBUL_DATE = new Intl.DateTimeFormat('tr-TR', {
  timeZone: 'Europe/Istanbul',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** Erişim tarihi `GG.AA.YYYY`: `fetchedAt` (an) İstanbul gününe çevrilir, yoksa `retrievedAt` günü. */
export function accessDateOf(source: Pick<SourceItem, 'retrievedAt' | 'fetchedAt'>): string | null {
  if (source.fetchedAt) {
    const t = new Date(source.fetchedAt);
    if (!Number.isNaN(t.getTime())) return ISTANBUL_DATE.format(t);
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(source.retrievedAt ?? '');
  return m ? `${m[3]}.${m[2]}.${m[1]}` : null;
}

/** Çipte künye yanındaki kısa bilgi: "UYAP, erişim 17.10.2026". */
export function chipMeta(source: SourceItem): string {
  const date = accessDateOf(source);
  const portal = portalName(source);
  return date ? `${portal}, erişim ${date}` : portal;
}

/** Çipin erişilebilir adı: "Kaynak: {künye} ({bilgi}). Durum: {etiket}." */
export function chipLabel(
  source: SourceItem,
  status: KunyeStatus | undefined,
  reason?: CitationItem['reason'],
): string {
  const kunye = source.shortKunye.endsWith('.')
    ? source.shortKunye.slice(0, -1)
    : source.shortKunye;
  const meta = chipMeta(source);
  if (!status) return `Kaynak: ${source.shortKunye} (${meta})`;
  const statusText =
    status === 'out_of_context' && reason === 'quote_mismatch'
      ? 'Alıntı kaynakta bulunamadı'
      : CITATION_STATUS_TEXT[status];
  return `Kaynak: ${kunye} (${meta}). Durum: ${statusText}.`;
}

// Güvenli bağlantı izin listesi (kurumsal web ile aynı resmî alan adları). Yalnız https, kullanıcı
// adı/parola yok; diğer bağlantılar düz metin kalır.
const EXACT_HOSTS = new Set([
  'bedesten.adalet.gov.tr',
  'mevzuat.adalet.gov.tr',
  'www.mevzuat.gov.tr',
  'mevzuat.gov.tr',
  'kararlar.uyusmazlik.gov.tr',
]);
const SUFFIX_HOSTS = ['.anayasa.gov.tr'];

export function safeHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  if (url.port !== '' && url.port !== '443') return null;
  const host = url.hostname;
  return EXACT_HOSTS.has(host) || SUFFIX_HOSTS.some((s) => host.endsWith(s))
    ? url.toString()
    : null;
}
