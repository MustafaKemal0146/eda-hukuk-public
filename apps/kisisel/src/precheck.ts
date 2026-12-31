// Gönder öncesi kontrol: dilekçe Word'e veya UYAP'a (UDF) çıkmadan önce tek ekranda gösterilecekler.
//
// 1. Künyeler: metindeki her karar künyesi yerel karar arşiviyle (resmî portaldan okunmuş kararlar)
//    karşılaştırılır. Esas ve karar numarası tutan karar "arşivde"; numaralardan biri tutup diğeri ya da
//    tarih tutmayan "farklı" (yanlış yazılmış künye en sık bu şekilde görünür); hiç tutmayan
//    "doğrulanmadı". Daire yazılmışsa arşivdeki kararın dairesi de aynı olmalıdır.
// 2. Alıntılar: tırnak içindeki uzun alıntılar, dilekçede künyesi geçen arşivdeki kararların metninde
//    aranır (sohbetteki alıntı denetimiyle aynı kural, `matchQuote`; bulanık eşleşme yok).
// 3. Kalan uyarı işaretleri ("[KONTROL EDİN: …]", sohbetten aktarımda eklenir) ve kişisel veri gizleme
//    etiketleri ("[KISI_AB12]" gibi): ikisi de çıktıya olduğu gibi basılır.
//
// Hiçbir şey değiştirilmez; yalnız rapor üretilir. Ağ yoktur: arşivde olmayan karar "doğrulanmadı" kalır.
import { CONFIG_DEFAULTS } from '@eda/contracts/config/defaults';
import { type Block, docToBlocks } from '@eda/editor/office';
import { tokenRegex } from '@eda/kvkk';
import { COPY_WARNING_LABEL } from '@eda/legal/citation-tags';
import {
  chamberInfo,
  extractAll,
  extractQuotes,
  matchQuote,
  type ParsedKunye,
} from '@eda/legal/kunye';
import { type ArchivedCase, type DecisionArchive, decisionText, foldTr } from './archive.ts';

/** Dilekçede bu uzunluğun altındaki tırnak içi ifade terimdir (ör. "haklı neden"), alıntı sayılmaz. */
export const PRECHECK_QUOTE_MIN_CHARS = 40;
const FRAGMENT = { fragmentMinChars: CONFIG_DEFAULTS['citations.quoteFragmentMinChars'] };
const SHOWN_MAX = 160;
const ITEMS_MAX = 200;

export type PrecheckDecision = { kaynak: ArchivedCase['source']; id: string; kunye: string };

export type PrecheckItem =
  | { tur: 'isaret'; metin: string; not: string }
  | { tur: 'maske'; metin: string }
  | {
      tur: 'kunye';
      metin: string;
      durum: 'arsivde' | 'farkli' | 'dogrulanmadi';
      karar?: PrecheckDecision;
      /** `farkli`: tutmayan alanlar. */
      fark?: ('esas' | 'karar' | 'tarih')[];
      /** `farkli`: tutmayan alanların arşivdeki kararda yazan doğru değerleri (tarih ISO). */
      dogru?: { esas?: string; karar?: string; tarih?: string };
    }
  | {
      tur: 'alinti';
      metin: string;
      durum: 'bulundu' | 'bulunamadi' | 'denetlenemedi';
      karar?: PrecheckDecision;
    };

export type PrecheckResult = {
  /** Çıktıdan önce bakılması gerekenler (sorunsuz künye ve bulunan alıntı sayılmaz). */
  sorun: number;
  maddeler: PrecheckItem[];
};

const isProblem = (i: PrecheckItem): boolean =>
  i.tur === 'isaret' ||
  i.tur === 'maske' ||
  (i.tur === 'kunye' && i.durum !== 'arsivde') ||
  (i.tur === 'alinti' && i.durum === 'bulunamadi');

/** Dilekçenin düz metni: her paragraf/başlık/madde ayrı, aralarında boş satır (alıntı paragraf içinde kalır). */
export function documentText(doc: unknown): string {
  const blocks: Block[] = docToBlocks(doc as Parameters<typeof docToBlocks>[0]);
  return blocks
    .map((b) => b.runs.map((r) => r.text).join(''))
    .filter((t) => t.trim() !== '')
    .join('\n\n');
}

const shorten = (s: string): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > SHOWN_MAX ? `${t.slice(0, SHOWN_MAX - 1)}…` : t;
};

const decisionOf = (c: ArchivedCase): PrecheckDecision => ({
  kaynak: c.source,
  id: c.documentId,
  kunye: c.shortKunye,
});

/** Künyede daire yazılmışsa arşivdeki kararın dairesi aynı olmalı ("9. Hukuk Dairesi"). */
function sameChamber(k: ParsedKunye, c: ArchivedCase): boolean {
  const info = k.chamberCode ? chamberInfo(k.chamberCode) : null;
  if (!info) return true;
  return foldTr(`${c.chamber} ${c.shortKunye}`).includes(foldTr(info.name));
}

type KunyeVerdict = {
  durum: 'arsivde' | 'farkli' | 'dogrulanmadi';
  match: ArchivedCase | null;
  fark?: ('esas' | 'karar' | 'tarih')[];
};

function judgeKunye(k: ParsedKunye, index: readonly ArchivedCase[]): KunyeVerdict {
  const esas = k.esas?.canon ?? null;
  const karar = k.karar?.canon ?? null;
  if (esas === null && karar === null) return { durum: 'dogrulanmadi', match: null };
  const near = index.filter(
    (c) =>
      sameChamber(k, c) &&
      ((esas !== null && c.esas === esas) || (karar !== null && c.karar === karar)),
  );
  let best: KunyeVerdict | null = null;
  for (const c of near) {
    const fark: ('esas' | 'karar' | 'tarih')[] = [];
    if (esas !== null && c.esas !== null && c.esas !== esas) fark.push('esas');
    if (karar !== null && c.karar !== null && c.karar !== karar) fark.push('karar');
    if (k.date !== null && c.date !== null && k.date !== c.date) fark.push('tarih');
    // Tek numaralı künye ("E. 2020/1234") yalnız tarih de tutarsa arşivdeki karar sayılır.
    const bothNumbers = esas !== null && karar !== null;
    const anchored = bothNumbers || (k.date !== null && c.date === k.date);
    if (fark.length === 0 && anchored) return { durum: 'arsivde', match: c };
    if (fark.length > 0 && best === null) best = { durum: 'farkli', match: c, fark };
  }
  return best ?? { durum: 'dogrulanmadi', match: null };
}

function correctOf(
  fark: readonly ('esas' | 'karar' | 'tarih')[],
  c: ArchivedCase,
): { esas?: string; karar?: string; tarih?: string } {
  return {
    ...(fark.includes('esas') && c.esas ? { esas: c.esas } : {}),
    ...(fark.includes('karar') && c.karar ? { karar: c.karar } : {}),
    ...(fark.includes('tarih') && c.date ? { tarih: c.date } : {}),
  };
}

const MARKER = new RegExp(String.raw`\[${COPY_WARNING_LABEL}:\s*([^\]]{0,400})\]`, 'gu');

export function precheckDocument(
  doc: unknown,
  archive: Pick<DecisionArchive, 'caseIndex' | 'get'>,
  today: string,
): PrecheckResult {
  const text = documentText(doc);
  const items: PrecheckItem[] = [];

  for (const m of text.matchAll(MARKER)) {
    items.push({ tur: 'isaret', metin: m[0], not: (m[1] ?? '').trim() });
  }
  for (const m of text.matchAll(tokenRegex())) items.push({ tur: 'maske', metin: m[0] });

  // Uyarı işaretinin kendisi künye taramasına girmesin (işaretin içindeki metin künye değildir).
  const scan = text.replace(MARKER, (m) => ' '.repeat(m.length));
  const index = archive.caseIndex();
  const cited = new Map<string, ArchivedCase>();
  for (const c of extractAll(scan, { today }).citations) {
    if (c.kind !== 'decision_free' || c.kunye === null) continue;
    const v = judgeKunye(c.kunye, index);
    if (v.match) cited.set(`${v.match.source}:${v.match.documentId}`, v.match);
    items.push({
      tur: 'kunye',
      metin: shorten(c.raw),
      durum: v.durum,
      ...(v.match ? { karar: decisionOf(v.match) } : {}),
      ...(v.fark && v.match ? { fark: v.fark, dogru: correctOf(v.fark, v.match) } : {}),
    });
  }

  const quotes = extractQuotes(scan, { minChars: PRECHECK_QUOTE_MIN_CHARS });
  if (quotes.length > 0) {
    const texts = [...cited.values()].flatMap((c) => {
      const d = archive.get({ source: c.source, documentId: c.documentId });
      return d ? [{ c, body: decisionText(d) }] : [];
    });
    for (const q of quotes) {
      const metin = shorten(q.quote);
      if (texts.length === 0) {
        items.push({ tur: 'alinti', metin, durum: 'denetlenemedi' });
        continue;
      }
      const hit = texts.find((t) => matchQuote(q.quote, [t.body], FRAGMENT).status === 'matched');
      items.push(
        hit
          ? { tur: 'alinti', metin, durum: 'bulundu', karar: decisionOf(hit.c) }
          : { tur: 'alinti', metin, durum: 'bulunamadi' },
      );
    }
  }

  const ordered = [...items.filter(isProblem), ...items.filter((i) => !isProblem(i))].slice(
    0,
    ITEMS_MAX,
  );
  return { sorun: items.filter(isProblem).length, maddeler: ordered };
}
