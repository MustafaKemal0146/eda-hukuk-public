'use client';
// Gönder öncesi kontrol paneli: Word/UDF indirilmeden önce künye, alıntı, kalan uyarı işareti ve gizleme
// etiketleri tek yerde. Sorunlar üstte; sorunsuz künye ve alıntılar altta güven için listelenir.
import { Alert, Badge, Button } from '@eda/ui';
import type { PrecheckItem, PrecheckResult } from '../../lib/api.ts';
import { isoToTr } from '../../lib/sources.ts';

type Tone = 'success' | 'warning' | 'danger' | 'neutral';

const FARK: Readonly<Record<'esas' | 'karar' | 'tarih', string>> = {
  esas: 'esas no',
  karar: 'karar no',
  tarih: 'tarih',
};

/** Rozet, ton ve açıklama (madde türü + durum). */
export function precheckView(i: PrecheckItem): { badge: string; tone: Tone; detail: string } {
  switch (i.tur) {
    case 'isaret':
      return {
        badge: 'Uyarı işareti',
        tone: 'warning',
        detail: `${i.not}. Bu işaret çıktıya basılır; kontrol edip silin.`,
      };
    case 'maske':
      return {
        badge: 'Gizleme etiketi',
        tone: 'danger',
        detail: 'Yerine gerçek ad ya da bilgiyi yazın; etiket çıktıya olduğu gibi basılır.',
      };
    case 'kunye':
      if (i.durum === 'arsivde')
        return {
          badge: 'Arşivde',
          tone: 'success',
          detail: `Arşivdeki kararla tutuyor: ${i.karar?.kunye ?? ''}`,
        };
      if (i.durum === 'farkli') {
        const d = i.dogru ?? {};
        const right = [
          d.esas ? `esas no ${d.esas}` : null,
          d.karar ? `karar no ${d.karar}` : null,
          d.tarih ? `tarih ${isoToTr(d.tarih)}` : null,
        ].filter(Boolean);
        const wrong = (i.fark ?? []).map((f) => FARK[f]).join(', ');
        return {
          badge: 'Künye farklı',
          tone: 'danger',
          detail:
            right.length > 0
              ? `Arşivdeki aynı kararda ${right.join(', ')} yazıyor. Künyeyi düzeltin.`
              : `Arşivdeki kararla tutmayan: ${wrong}. Künyeyi kontrol edin.`,
        };
      }
      return {
        badge: 'Doğrulanmadı',
        tone: 'warning',
        detail:
          'Bu karar arşivinizde yok. Sohbette getirip okuyun ya da resmî portaldan kontrol edin.',
      };
    case 'alinti':
      if (i.durum === 'bulundu')
        return {
          badge: 'Alıntı doğru',
          tone: 'success',
          detail: `Karar metninde geçiyor: ${i.karar?.kunye ?? ''}`,
        };
      if (i.durum === 'bulunamadi')
        return {
          badge: 'Alıntı bulunamadı',
          tone: 'danger',
          detail: 'Dilekçede künyesi geçen kararların metninde bu cümle yok.',
        };
      return {
        badge: 'Denetlenemedi',
        tone: 'neutral',
        detail:
          'Dilekçede arşivdeki bir karar yok; alıntı kanundan değilse kaynağını kontrol edin.',
      };
  }
}

export const decisionHref = (k: { kaynak: string; id: string }) =>
  `/?karar=${k.kaynak}/${encodeURIComponent(k.id)}`;

export function PrecheckPanel({
  result,
  format,
  onReveal,
  onDownload,
  onClose,
}: {
  result: PrecheckResult;
  format: 'word' | 'udf';
  /** Maddeyi editörde seçer; bulunamazsa false. */
  onReveal: (text: string) => boolean;
  onDownload: () => void;
  onClose: () => void;
}) {
  const label = format === 'word' ? 'Word' : 'UYAP (UDF)';
  return (
    <section
      aria-labelledby="precheck-title"
      className="flex max-h-[45vh] flex-col gap-2 overflow-auto rounded-md border border-border bg-surface px-3 py-3"
      data-precheck
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2
          id="precheck-title"
          className="min-w-0 flex-1 basis-full text-body font-medium text-fg sm:basis-auto"
        >
          {result.sorun === 1
            ? 'İndirmeden önce bakmanız gereken 1 konu var'
            : `İndirmeden önce bakmanız gereken ${result.sorun} konu var`}
        </h2>
        <Button size="sm" variant="outline" leadingIcon="action.export" onClick={onDownload}>
          Yine de {label} indir
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Kapat
        </Button>
      </div>
      <ul className="flex flex-col gap-1.5">
        {result.maddeler.map((m, n) => {
          const v = precheckView(m);
          const karar = 'karar' in m ? m.karar : undefined;
          return (
            <li
              key={n}
              data-durum={'durum' in m ? m.durum : m.tur}
              className="flex flex-wrap items-start gap-2 rounded-md border border-border px-3 py-2"
            >
              <Badge tone={v.tone} size="sm">
                {v.badge}
              </Badge>
              <div className="min-w-0 flex-1 basis-60">
                <p className="break-words text-body-sm text-fg">{m.metin}</p>
                <p className="text-caption text-fg-muted">{v.detail}</p>
              </div>
              <div className="flex gap-1">
                <Button size="sm" variant="ghost" onClick={() => onReveal(m.metin)}>
                  Göster
                </Button>
                {karar && (
                  <a
                    href={decisionHref(karar)}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex h-8 items-center rounded-md px-2.5 text-body-sm text-primary hover:bg-surface-sunken"
                  >
                    Kararı aç
                  </a>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Sorunsuz kontrol sonrası kısa bilgi (indirme sürer). */
export function PrecheckClean({
  result,
  onClose,
}: {
  result: PrecheckResult;
  onClose: () => void;
}) {
  const kunye = result.maddeler.filter((m) => m.tur === 'kunye').length;
  const alinti = result.maddeler.filter((m) => m.tur === 'alinti' && m.durum === 'bulundu').length;
  const parts = [
    kunye > 0 ? `${kunye} künye arşivdeki kararlarla` : null,
    alinti > 0 ? `${alinti} alıntı karar metniyle` : null,
  ].filter(Boolean);
  return (
    <Alert
      tone="success"
      title="Kontrol temiz"
      actions={
        <Button size="sm" variant="ghost" onClick={onClose}>
          Kapat
        </Button>
      }
    >
      {parts.length > 0
        ? `${parts.join(', ')} tuttu; kalan işaret veya gizleme etiketi yok.`
        : 'Kalan uyarı işareti veya gizleme etiketi yok; dilekçede karar künyesi geçmiyor.'}
    </Alert>
  );
}
