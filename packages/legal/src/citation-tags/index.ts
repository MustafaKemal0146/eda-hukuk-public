// `[K#]` etiket işleme (025 §4.4; 053-02 §5.3). Model künye yazmaz, etiket yazar; ekranda etiket kısa
// künye çipine döner (künye `data-sources` kaydından). Yalnız TAM etiket işlenir; akışta yarım kalan
// `[K` / `[K3` ham metin kalır. Kod, satır içi kod ve bağlantı metni içinde etiket işlenmez.
import { extractAll } from '../kunye/extract.ts';
import type { ParsedKunye } from '../kunye/types.ts';

/** Tam etiket: `[K3]` ve toleranslı çoklu biçim `[K3, K5]`. */
const CITATION_RE = /\[(K[1-9]\d{0,3}(?:\s*,\s*K[1-9]\d{0,3})*)\]/g;
const REF_RE = /K[1-9]\d{0,3}/g;

export type CitationSegment = { type: 'text'; value: string } | { type: 'cite'; refs: string[] };

export function splitCitations(text: string): CitationSegment[] {
  const out: CitationSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(CITATION_RE)) {
    const start = m.index ?? 0;
    if (start > last) out.push({ type: 'text', value: text.slice(last, start) });
    out.push({ type: 'cite', refs: (m[1] ?? '').match(REF_RE) ?? [] });
    last = start + m[0].length;
  }
  if (last < text.length) out.push({ type: 'text', value: text.slice(last) });
  return out;
}

/** Metindeki benzersiz etiketler, ilk geçiş sırasıyla. */
export function citedRefs(text: string): string[] {
  const seen = new Set<string>();
  for (const s of splitCitations(text)) if (s.type === 'cite') for (const r of s.refs) seen.add(r);
  return [...seen];
}

const PARTIAL_TAIL = /\[((?:K[\dK,\s]{0,40})?)$/;

function insideCodeAtEnd(text: string): boolean {
  const fences = text.match(/^\s{0,3}(```|~~~)/gm)?.length ?? 0;
  if (fences % 2 === 1) return true;
  const lastLine = text.slice(text.lastIndexOf('\n') + 1);
  return (lastLine.match(/`/g)?.length ?? 0) % 2 === 1;
}

/**
 * Akış sonundaki yarım etiketi (`[`, `[K`, `[K3`, `[K3, K`) korur: streamdown'ın eksik bağlantı
 * tamamlayıcısı bunu bağlantıya çevirmesin diye `[` karakter referansıyla (`&#91;`) yazılır; ekranda
 * ham `[K3` görünür. Kod bloğu içindeyse dokunulmaz.
 */
/** İç araç adları kullanıcıya gösterilmez (#62): model yazsa bile okunur karşılığıyla değiştirilir. */
const TOOL_NAME_LABELS: readonly [RegExp, string][] = [
  [/\bget_legislation_article\b/g, 'madde metni getirme'],
  [/\bsearch_legislation\b/g, 'mevzuat araması'],
  [/\bsearch_decisions\b/g, 'karar araması'],
  [/\bget_decision\b/g, 'karar metni getirme'],
  [/\bsearch_case_files\b/g, 'dosya araması'],
  [/\bcalculate_deadline\b/g, 'süre hesabı'],
  [/\bcreate_document\b/g, 'belge hazırlama'],
  [/\bedit_document\b/g, 'belge düzenleme'],
  [/\bsubmit_outline\b/g, 'belge planı'],
];

export function hideToolNames(text: string): string {
  let out = text;
  for (const [re, label] of TOOL_NAME_LABELS) out = out.replace(re, label);
  return out;
}

export function protectPartialCitation(text: string): string {
  const m = PARTIAL_TAIL.exec(text);
  if (!m || insideCodeAtEnd(text)) return text;
  return `${text.slice(0, m.index)}&#91;${m[1] ?? ''}`;
}

// --- rehype eklentisi (streamdown sanitize SONRASI çalışır) ----------------------------------

/** Çip öğesinin hast etiket adı; MessageContent bu adı `SourceChip`e eşler. */
export const CITE_TAG = 'eda-cite';

type HastText = { type: 'text'; value: string };
type HastElement = {
  type: 'element';
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
};
type HastNode = HastText | HastElement | { type: string; children?: HastNode[] };

const SKIP_TAGS = new Set(['code', 'pre', 'a', 'kbd', 'samp']);

function isElement(n: HastNode): n is HastElement {
  return n.type === 'element';
}

function transformChildren(children: HastNode[]): HastNode[] {
  // Bitişik metin düğümleri birleştirilir: etiket iki düğüme bölünmüş olabilir.
  const merged: HastNode[] = [];
  for (const c of children) {
    const prev = merged.at(-1);
    if (c.type === 'text' && prev?.type === 'text') {
      (prev as HastText).value += (c as HastText).value;
    } else {
      merged.push(c.type === 'text' ? { type: 'text', value: (c as HastText).value } : c);
    }
  }
  const out: HastNode[] = [];
  for (const c of merged) {
    if (c.type === 'text') {
      for (const seg of splitCitations((c as HastText).value)) {
        out.push(
          seg.type === 'text'
            ? { type: 'text', value: seg.value }
            : {
                type: 'element',
                tagName: CITE_TAG,
                properties: { dataRefs: seg.refs.join(' ') },
                children: [],
              },
        );
      }
      continue;
    }
    if (isElement(c) && SKIP_TAGS.has(c.tagName)) {
      out.push(c);
      continue;
    }
    if ('children' in c && Array.isArray(c.children)) c.children = transformChildren(c.children);
    out.push(c);
  }
  return out;
}

/** `[K#]` metnini `<eda-cite data-refs="K1 K3">` öğesine çevirir (yerinde). */
export function rehypeCitations() {
  return (tree: { children?: unknown }) => {
    if (Array.isArray(tree.children)) {
      tree.children = transformChildren(tree.children as HastNode[]);
    }
  };
}

/** `data-refs` özniteliğini okur (hast `dataRefs` veya React prop `data-refs`). */
export function refsFromProps(props: Record<string, unknown>): string[] {
  const node = props.node as { properties?: Record<string, unknown> } | undefined;
  const raw = props['data-refs'] ?? node?.properties?.dataRefs;
  const value = Array.isArray(raw) ? raw.join(' ') : typeof raw === 'string' ? raw : '';
  return value.match(REF_RE) ?? [];
}

// --- Kopyalama serileştirmesi (052 §5.1 MessageActions) --------------------------------------

export type CopySource = { shortKunye: string; title: string };

/**
 * Kopyalama/aktarım uyarıları. Sohbette görünen künye ve alıntı uyarıları metin sohbetten çıkınca
 * kaybolmamalı (dilekçeye aktarılan doğrulanmamış atıf mahkemeye gidebilir): uyarı metne
 * `[KONTROL EDİN: …]` işaretiyle yazılır, avukat silmeden belge temizlenmiş sayılmaz.
 */
export type CopyOptions = {
  /** Etiket -> uyarı (künye doğrulanmadı, alıntı kaynakta bulunamadı …). */
  warnings?: ReadonlyMap<string, string>;
  /**
   * Verilirse (Europe/Istanbul günü, ISO) etiketsiz yazılmış karar künyeleri de aranır ve
   * atıf yapılan bir kaynağın esas/karar numarasıyla eşleşmeyenler işaretlenir.
   */
  untaggedKunyeToday?: string;
};

export const COPY_WARNING_LABEL = 'KONTROL EDİN';
export const MISSING_SOURCE_NOTE = 'Bu kaynak sohbette getirilmedi';
export const UNTAGGED_KUNYE_NOTE = 'Bu karar künyesi resmî kaynaktan doğrulanmadı';

const warningMark = (notes: readonly string[]): string =>
  notes.length === 0 ? '' : ` [${COPY_WARNING_LABEL}: ${notes.join('; ')}]`;

type CaseKey = string;
const caseKeys = (k: { esas: { canon: string } | null; karar: { canon: string } | null }) =>
  [k.esas ? `E${k.esas.canon}` : null, k.karar ? `K${k.karar.canon}` : null].filter(
    (x): x is CaseKey => x !== null,
  );

/** Atıf yapılan kaynakların künyelerindeki esas/karar numaraları (etiketsiz künye eşleşmesi için). */
function citedCaseKeys(
  refs: readonly string[],
  sources: ReadonlyMap<string, CopySource>,
  warnings: ReadonlyMap<string, string>,
  today: string,
): Set<CaseKey> {
  const keys = new Set<CaseKey>();
  for (const r of refs) {
    const s = sources.get(r);
    if (!s || warnings.has(r)) continue;
    for (const c of extractAll(s.shortKunye, { today }).citations) {
      if (c.kunye) for (const k of caseKeys(c.kunye)) keys.add(k);
    }
  }
  return keys;
}

function markUntagged(text: string, verified: ReadonlySet<CaseKey>, today: string): string {
  const spans = extractAll(text, { today })
    .citations.filter((c) => c.kind === 'decision_free' && c.kunye !== null)
    .filter((c) => !caseKeys(c.kunye as ParsedKunye).some((k) => verified.has(k)))
    .map((c) => c.span.end)
    .sort((a, b) => b - a);
  let out = text;
  for (const end of spans)
    out = `${out.slice(0, end)}${warningMark([UNTAGGED_KUNYE_NOTE])}${out.slice(end)}`;
  return out;
}

/**
 * Etiketler kısa künyeyle yazılır, sonda atıf yapılan kaynakların listesi (defter §28.10).
 * `opts.warnings` verilirse uyarılı etiketin künyesinin ve kaynak satırının yanına işaret düşülür;
 * kaynağı sohbette olmayan etiket her zaman işaretlenir.
 */
export function serializeForCopy(
  text: string,
  sources: ReadonlyMap<string, CopySource>,
  heading: string,
  opts: CopyOptions = {},
): string {
  const warnings = opts.warnings ?? new Map<string, string>();
  const refs = citedRefs(text);
  const today = opts.untaggedKunyeToday;
  const verified = today ? citedCaseKeys(refs, sources, warnings, today) : new Set<CaseKey>();
  const body = splitCitations(text)
    .map((s) => {
      if (s.type === 'text') return today ? markUntagged(s.value, verified, today) : s.value;
      const names = s.refs.map((r) => sources.get(r)?.shortKunye);
      const notes = [
        ...new Set(
          s.refs.flatMap((r) => {
            const w = warnings.get(r);
            if (w) return [w];
            return sources.has(r) ? [] : [MISSING_SOURCE_NOTE];
          }),
        ),
      ];
      const cite = names.every((n) => n !== undefined)
        ? `(${names.join('; ')})`
        : `[${s.refs.join(', ')}]`;
      return `${cite}${warningMark(notes)}`;
    })
    .join('');
  const listed = refs.flatMap((r) => {
    const s = sources.get(r);
    const w = warnings.get(r);
    return s
      ? [`- ${s.shortKunye}${s.title ? ` — ${s.title}` : ''}${warningMark(w ? [w] : [])}`]
      : [];
  });
  return listed.length === 0 ? body : `${body.trimEnd()}\n\n${heading}\n${listed.join('\n')}\n`;
}
