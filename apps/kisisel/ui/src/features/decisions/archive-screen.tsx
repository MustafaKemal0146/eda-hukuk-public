'use client';
// Kararlarım: okunan kararların yerel arşivi. Arama internetsizdir (bilgisayardaki tam metin dizini);
// sonuç satırında künye, mahkeme, tarih ve eşleşen yer vurgulu parça. Satır kararı okuyucuda açar.
import { Alert, Button, EmptyState, Input, Loader } from '@eda/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { Api, ArchiveItem, ArchiveList, DecisionSource } from '../../lib/api.ts';
import { isoToTr } from '../../lib/sources.ts';

const DEBOUNCE_MS = 250;

/** Parçayı eşleşme konumlarıyla `<mark>`lı düğümlere böler (HTML eklenmez). */
export function markedText(text: string, marks: readonly [number, number][]): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const [a, b] of marks) {
    if (a < at || b <= a || b > text.length) continue;
    if (a > at) out.push(text.slice(at, a));
    out.push(
      <mark key={a} className="rounded-xs bg-warning-soft px-0.5 text-fg">
        {text.slice(a, b)}
      </mark>,
    );
    at = b;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export function ArchiveScreen({
  api,
  onOpen,
}: {
  api: Api;
  onOpen: (source: DecisionSource, documentId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<ArchiveList | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  useEffect(() => {
    const mine = ++seq.current;
    setLoading(true);
    const t = window.setTimeout(
      () => {
        api
          .searchArchive(query, page)
          .then((r) => {
            if (mine !== seq.current) return;
            setResult(r);
            setFailed(false);
          })
          .catch(() => mine === seq.current && setFailed(true))
          .finally(() => mine === seq.current && setLoading(false));
      },
      query === '' ? 0 : DEBOUNCE_MS,
    );
    return () => window.clearTimeout(t);
  }, [api, query, page]);

  const pages = result ? Math.max(1, Math.ceil(result.toplam / result.sayfaBoyu)) : 1;
  const searching = query.trim() !== '';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="shrink-0 border-b border-border px-4 pt-4 pb-3 sm:px-6">
        <h1 className="font-display text-title-lg font-semibold text-fg">Kararlarım</h1>
        <p className="mt-0.5 text-body-sm text-fg-muted">
          Okuduğunuz kararlar bu bilgisayarda saklanır; arama internetsiz çalışır ve resmî siteye
          gitmez.
        </p>
        <div className="mt-3 max-w-xl">
          <Input
            type="search"
            aria-label="Kararlarımda ara"
            placeholder="Kelime, daire veya esas numarası (ör. kıdem tazminatı, 2020/1234)"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
          />
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6" aria-busy={loading}>
        {failed ? (
          <Alert tone="danger" title="Arşiv okunamadı">
            Uygulama hâlâ açık mı? Sayfayı yenileyip yeniden deneyin.
          </Alert>
        ) : result === null ? (
          <Loader label="Arşiv yükleniyor" />
        ) : result.toplam === 0 ? (
          <EmptyState
            icon="nav.decisions"
            as="h2"
            title={searching ? 'Eşleşen karar yok' : 'Arşiviniz boş'}
            description={
              searching
                ? 'Başka bir kelime deneyin. Yalnız daha önce okunan kararlar aranır.'
                : 'Sohbette okunan ya da açtığınız kararlar burada birikir.'
            }
          />
        ) : (
          <>
            <p className="mb-3 text-caption text-fg-subtle" aria-live="polite">
              {searching ? `${result.toplam} karar eşleşti` : `${result.toplam} karar arşivde`}
            </p>
            <ul className="flex flex-col gap-2">
              {result.items.map((it) => (
                <ArchiveRow key={`${it.source}:${it.documentId}`} item={it} onOpen={onOpen} />
              ))}
            </ul>
            {pages > 1 && (
              <nav aria-label="Sayfalar" className="mt-4 flex items-center justify-between gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  leadingIcon="control.chevron-left"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Önceki
                </Button>
                <span className="text-caption text-fg-muted">
                  Sayfa {page} / {pages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  trailingIcon="control.chevron-right"
                  disabled={page >= pages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Sonraki
                </Button>
              </nav>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ArchiveRow({
  item,
  onOpen,
}: {
  item: ArchiveItem;
  onOpen: (source: DecisionSource, documentId: string) => void;
}) {
  const date = isoToTr(item.decisionDate);
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(item.source, item.documentId)}
        className="w-full rounded-lg border border-border bg-surface p-3 text-left transition-colors duration-fast hover:bg-surface-sunken focus-visible:focus-ring"
      >
        <span className="block text-body-sm font-semibold text-fg">{item.shortKunye}</span>
        <span className="mt-0.5 block text-caption text-fg-muted">
          {item.court}
          {date ? `, karar tarihi ${date}` : ''}
        </span>
        {item.snippet && (
          <span className="mt-2 block text-body-sm text-fg-muted">
            {markedText(item.snippet.text, item.snippet.marks)}
          </span>
        )}
      </button>
    </li>
  );
}
