'use client';
// Kaynak paneli (kurumsal web kaynak panelinin sade hâli): yanıtta kullanılan karar ve mevzuat künyesi,
// portal ve erişim tarihi, modelin okuduğu metin ve resmî portal bağlantısı.
import type { SourceItem } from '@eda/contracts/stream';
import { Button, EmptyState, Icon, IconButton, SourceChip } from '@eda/ui';
import { useEffect, useRef } from 'react';
import { type CitationCheck, decisionKeyOf } from '../../lib/chat-types.ts';
import { accessDateOf, chipLabel, portalName, safeHref } from '../../lib/sources.ts';

function SourceCard({
  source,
  check,
  active,
  focusTick,
  onRead,
}: {
  source: SourceItem;
  check: CitationCheck | undefined;
  active: boolean;
  focusTick: number;
  onRead?: (() => void) | undefined;
}) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!active || focusTick === 0) return;
    const el = ref.current;
    if (!el) return;
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    el.focus({ preventScroll: true });
  }, [active, focusTick]);
  const href = safeHref(source.url);
  const date = accessDateOf(source);
  const relevance = source.relevance === 'high' ? 'Alaka: yüksek' : 'Alaka: orta';
  return (
    <li
      ref={ref}
      tabIndex={-1}
      data-ref={source.ref}
      aria-current={active ? 'true' : undefined}
      className={
        active
          ? 'flex flex-col gap-2 rounded-md border border-border-strong bg-primary-soft p-3 shadow-1 transition-colors duration-fast focus-visible:focus-ring'
          : 'flex flex-col gap-2 rounded-md border border-border bg-surface p-3 transition-colors duration-fast focus-visible:focus-ring'
      }
    >
      <div className="flex min-w-0 items-center gap-2">
        <SourceChip
          shortKunye={source.shortKunye}
          {...(check ? { status: check.status } : {})}
          label={chipLabel(source, check?.status, check?.reason)}
        />
      </div>
      <p className="text-body-sm font-medium text-fg">{source.title}</p>
      <p className="text-caption text-fg-subtle">
        {[portalName(source), date ? `erişim ${date}` : null, relevance]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {source.excerpt ? (
        <>
          <p className="text-caption font-medium text-fg-muted">Metni okundu</p>
          <blockquote className="max-h-64 overflow-y-auto whitespace-pre-line rounded-sm border border-border bg-surface-sunken p-2 text-body-sm text-fg-muted">
            {source.excerpt}
          </blockquote>
        </>
      ) : (
        <p className="text-caption text-fg-subtle">
          Yalnız künye: metin okunmadı, resmî portalda açılabilir.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {onRead && decisionKeyOf(source) && (
          <Button variant="outline" size="sm" leadingIcon="nav.decisions" onClick={onRead}>
            Kararı oku
          </Button>
        )}
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
            className="inline-flex items-center gap-1.5 self-start text-body-sm text-fg hover:text-primary focus-visible:focus-ring"
          >
            Resmî portalda aç
            <Icon icon="action.external" size="sm" />
          </a>
        )}
      </div>
    </li>
  );
}

export function SourcesPanel({
  sources,
  statuses,
  activeRef,
  focusTick,
  onClose,
  onReadDecision,
}: {
  sources: readonly SourceItem[];
  statuses: ReadonlyMap<string, CitationCheck>;
  activeRef: string | null;
  focusTick: number;
  onClose?: () => void;
  /** Karar kaynağında "Kararı oku": tam metin okuyucuda, alıntı vurgulu. */
  onReadDecision?: (source: SourceItem) => void;
}) {
  return (
    <aside
      aria-labelledby="kaynaklar-baslik"
      className="flex h-full min-h-0 w-full flex-col border-l border-border bg-surface"
    >
      <header className="flex shrink-0 items-start gap-2 px-4 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <h2 id="kaynaklar-baslik" className="text-title font-semibold text-fg">
            Kaynaklar
          </h2>
          <p className="text-caption text-fg-subtle">
            {sources.length === 0
              ? 'Henüz kaynak getirilmedi'
              : `${sources.length} kaynak getirildi`}
          </p>
        </div>
        {onClose && (
          <IconButton icon="action.close" label="Kaynak panelini kapat" onClick={onClose} />
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {sources.length === 0 ? (
          <EmptyState
            icon="nav.decisions"
            as="h3"
            title="Henüz kaynak yok"
            description="Yanıtta kullanılan kararlar ve mevzuat burada künyesiyle listelenir."
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {sources.map((s) => (
              <SourceCard
                key={s.ref}
                source={s}
                check={statuses.get(s.ref)}
                active={activeRef === s.ref}
                focusTick={focusTick}
                onRead={onReadDecision ? () => onReadDecision(s) : undefined}
              />
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
