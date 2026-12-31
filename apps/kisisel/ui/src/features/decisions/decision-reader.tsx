'use client';
// Karar okuyucu: kararın tam metni (arşivden; arşivde yoksa bir kez resmî portaldan getirilip arşive
// yazılır). Sohbetten açıldıysa yanıttaki alıntılar metinde aranır: bulunan paragraf vurgulanır ve
// ekrana kaydırılır, bulunamayan alıntı açıkça söylenir. Arama kuralı alıntı denetimiyle aynıdır
// (`locateQuote` = `matchQuote`); "denetim bulundu dedi ama vurgu yok" gibi iki ayrı yorum oluşmaz.
import { CONFIG_DEFAULTS } from '@eda/contracts/config/defaults';
import { locateQuote } from '@eda/legal/kunye';
import { Alert, Button, Loader } from '@eda/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type Api, ApiError, type ArchivedDecision, type DecisionSource } from '../../lib/api.ts';
import { isoToTr, safeHref } from '../../lib/sources.ts';

const FRAGMENT = { fragmentMinChars: CONFIG_DEFAULTS['citations.quoteFragmentMinChars'] };

/** Karar metnini paragraflara böler (bölümler sırasıyla; boş satır paragraf sınırıdır). */
export function decisionParagraphs(doc: ArchivedDecision['karar']): string[] {
  return doc.sections
    .flatMap((s) => (s.markdown ?? '').split(/\n\s*\n/))
    .map((p) => p.trim())
    .filter((p) => p !== '');
}

export type QuoteResult = { quote: string; paragraphs: number[]; found: boolean };

/** Her alıntı için bulunduğu paragraflar; çok kısa alıntılar denetimdeki gibi atlanır. */
export function locateQuotes(
  quotes: readonly string[],
  paragraphs: readonly string[],
): QuoteResult[] {
  return quotes.flatMap((quote) => {
    const r = locateQuote(quote, paragraphs, FRAGMENT);
    if (r.status === 'too_short') return [];
    return [
      r.status === 'matched'
        ? { quote, paragraphs: r.paragraphs, found: true }
        : { quote, paragraphs: [], found: false },
    ];
  });
}

export function DecisionReader({
  api,
  source,
  documentId,
  quotes,
  onBack,
  onDeleted,
}: {
  api: Api;
  source: DecisionSource;
  documentId: string;
  /** Sohbetteki yanıtın bu karara atfettiği alıntılar (varsa vurgulanır). */
  quotes: readonly string[];
  onBack: () => void;
  onDeleted: () => void;
}) {
  const [data, setData] = useState<ArchivedDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const firstHit = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    setData(null);
    setError(null);
    api
      .loadDecision(source, documentId)
      .then(setData)
      .catch((e: unknown) =>
        setError(
          e instanceof ApiError && e.status === 404
            ? 'Bu karar resmî kaynakta bulunamadı.'
            : e instanceof ApiError && e.message
              ? e.message
              : 'Karar açılamadı. İnternet bağlantısını kontrol edip yeniden deneyin.',
        ),
      );
  }, [api, source, documentId]);

  const paragraphs = useMemo(() => (data ? decisionParagraphs(data.karar) : []), [data]);
  const results = useMemo(() => locateQuotes(quotes, paragraphs), [quotes, paragraphs]);
  const highlighted = useMemo(() => new Set(results.flatMap((r) => r.paragraphs)), [results]);
  const missing = results.filter((r) => !r.found);
  const first = Math.min(...highlighted);

  useEffect(() => {
    if (highlighted.size > 0) firstHit.current?.scrollIntoView({ block: 'center' });
  }, [highlighted]);

  const k = data?.karar;
  const href = safeHref(k?.url);
  const date = isoToTr(k?.decision_date ?? null);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-start gap-2 border-b border-border px-4 pt-4 pb-3 sm:px-6">
        <Button variant="ghost" size="sm" leadingIcon="control.chevron-left" onClick={onBack}>
          Geri
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-title font-semibold text-fg">
            {k ? k.title || 'Karar' : 'Karar'}
          </h1>
          {k && (
            <p className="text-caption text-fg-muted">
              {[
                k.court,
                k.chamber,
                k.esas_no ? `E. ${k.esas_no}` : null,
                k.karar_no ? `K. ${k.karar_no}` : null,
                date ? `T. ${date}` : null,
              ]
                .filter(Boolean)
                .join(', ')}
              {data?.arsivde ? ' · Bu bilgisayarda saklı' : ''}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {href && (
            <Button
              variant="outline"
              size="sm"
              leadingIcon="action.external"
              onClick={() => window.open(href, '_blank', 'noopener,noreferrer')}
            >
              Resmî portalda aç
            </Button>
          )}
          {data?.arsivde && (
            <Button
              variant="ghost"
              size="sm"
              leadingIcon="action.delete"
              loading={deleting}
              onClick={() => {
                setDeleting(true);
                void api
                  .deleteDecision(source, documentId)
                  .then(onDeleted)
                  .finally(() => setDeleting(false));
              }}
            >
              Arşivden sil
            </Button>
          )}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        {error ? (
          <Alert tone="danger" title="Karar açılamadı">
            {error}
          </Alert>
        ) : !data ? (
          <Loader label="Karar yükleniyor" />
        ) : data.karar.text_status !== 'ok' || paragraphs.length === 0 ? (
          <Alert tone="warning" title="Metin yok">
            Resmî kaynak bu kararın metnini vermiyor. Resmî portaldan bakabilirsiniz.
          </Alert>
        ) : (
          <article className="mx-auto max-w-3xl">
            {results.length > 0 && (
              <div className="mb-4 flex flex-col gap-2">
                {highlighted.size > 0 && (
                  <Alert tone="success">
                    Yanıttaki alıntı kararda bulundu; geçtiği paragraf sarıyla işaretli.
                  </Alert>
                )}
                {missing.map((m) => (
                  <Alert key={m.quote} tone="danger" title="Alıntı kararda bulunamadı">
                    “{m.quote}” bu kararın metninde geçmiyor. Dilekçede kullanmadan önce kontrol
                    edin.
                  </Alert>
                ))}
              </div>
            )}
            {paragraphs.map((p, i) => {
              const hit = highlighted.has(i);
              return (
                <p
                  key={i}
                  ref={i === first ? firstHit : undefined}
                  data-alinti={hit ? 'bulundu' : undefined}
                  className={
                    hit
                      ? 'mb-3 rounded-md border-l-4 border-warning bg-warning-soft px-3 py-2 font-serif text-body leading-relaxed text-fg'
                      : 'mb-3 font-serif text-body leading-relaxed text-fg'
                  }
                >
                  {p}
                </p>
              );
            })}
          </article>
        )}
      </div>
    </div>
  );
}
