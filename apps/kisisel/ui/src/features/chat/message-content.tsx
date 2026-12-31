'use client';
// Yanıt metni: streamdown (yalnız temizleyici) + `[K#]` etiketlerinin künye çipine dönüşmesi. Kurumsal
// web ile aynı kurallar (@eda/legal/citation-tags); ham HTML ve görsel çizilmez.
import type { SourceItem } from '@eda/contracts/stream';
import {
  CITE_TAG,
  hideToolNames,
  protectPartialCitation,
  refsFromProps,
  rehypeCitations,
} from '@eda/legal/citation-tags';
import { SourceChip } from '@eda/ui';
import { createContext, type ReactNode, useContext } from 'react';
import { type Components, defaultRehypePlugins, Streamdown } from 'streamdown';
import type { CitationCheck } from '../../lib/chat-types.ts';
import { chipLabel, chipMeta, safeHref } from '../../lib/sources.ts';

export type CitationContextValue = {
  sources: ReadonlyMap<string, SourceItem>;
  statuses: ReadonlyMap<string, CitationCheck>;
  onActivate?: (ref: string) => void;
};

const CitationContext = createContext<CitationContextValue | null>(null);

function CiteChips(props: Record<string, unknown>) {
  const ctx = useContext(CitationContext);
  const refs = refsFromProps(props);
  if (!ctx) return <>{`[${refs.join(', ')}]`}</>;
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1 align-middle max-sm:[&_[data-slot=chip-meta]]:hidden">
      {refs.map((ref) => {
        const source = ctx.sources.get(ref);
        if (!source) {
          return <SourceChip key={ref} shortKunye="?" label="Kaynak etiketi çözülemedi" />;
        }
        const check = ctx.statuses.get(ref);
        const status = check?.status;
        const onActivate = ctx.onActivate;
        return (
          <SourceChip
            key={ref}
            shortKunye={source.shortKunye}
            {...(status ? { status } : {})}
            meta={chipMeta(source)}
            label={chipLabel(source, status, check?.reason)}
            {...(onActivate ? { onActivate: () => onActivate(ref) } : {})}
          />
        );
      })}
    </span>
  );
}

function SafeLink({ href, children }: { href?: string | undefined; children?: ReactNode }) {
  const safe = safeHref(href);
  if (!safe) return <span>{children}</span>;
  return (
    <a
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
      className="text-primary underline underline-offset-2 hover:text-primary-hover focus-visible:focus-ring"
    >
      {children}
    </a>
  );
}

const COMPONENTS: Components = {
  a: ({ href, children }) => <SafeLink href={href}>{children}</SafeLink>,
  img: () => null,
  h1: ({ children }) => <h3 className="text-title font-semibold text-fg">{children}</h3>,
  h2: ({ children }) => <h3 className="text-title font-semibold text-fg">{children}</h3>,
  h3: ({ children }) => <h3 className="text-title font-semibold text-fg">{children}</h3>,
  h4: ({ children }) => <h4 className="text-body font-semibold text-fg">{children}</h4>,
  h5: ({ children }) => <h5 className="text-body font-semibold text-fg">{children}</h5>,
  h6: ({ children }) => <h5 className="text-body font-semibold text-fg">{children}</h5>,
  p: ({ children }) => <p>{children}</p>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  ul: ({ children }) => <ul className="list-disc space-y-1 pl-6">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal space-y-1 pl-6">{children}</ol>,
  li: ({ children }) => <li className="pl-1">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-border-strong pl-4 text-fg-muted">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="border-border" />,
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded-md border border-border bg-surface-sunken p-3 font-mono text-code [&_code]:border-0 [&_code]:bg-transparent [&_code]:px-0">
      {children}
    </pre>
  ),
  code: ({ children }) => <code className="font-mono">{children}</code>,
  inlineCode: ({ children }) => (
    <code className="rounded-sm border border-border bg-surface-sunken px-1 font-mono text-code">
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full border-collapse text-body-sm">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-surface-sunken">{children}</thead>,
  th: ({ children }) => (
    <th className="border-b border-border px-3 py-2 text-left font-semibold">{children}</th>
  ),
  td: ({ children }) => <td className="border-b border-border px-3 py-2 align-top">{children}</td>,
  [CITE_TAG]: CiteChips,
};

const REHYPE_PLUGINS = [
  // Yalnız temizleyici; ham HTML (`raw`) ve izin-her-şey `harden` bilerek çıkarıldı.
  ...(defaultRehypePlugins.sanitize ? [defaultRehypePlugins.sanitize] : []),
  rehypeCitations,
];

export function MessageContent({
  text,
  streaming,
  citations,
}: {
  text: string;
  streaming: boolean;
  citations: CitationContextValue;
}) {
  const shown = hideToolNames(text);
  return (
    <CitationContext.Provider value={citations}>
      <div className="min-w-0 text-prose text-fg">
        <Streamdown
          mode={streaming ? 'streaming' : 'static'}
          isAnimating={streaming}
          parseIncompleteMarkdown={streaming}
          skipHtml
          disallowedElements={['img']}
          rehypePlugins={REHYPE_PLUGINS}
          components={COMPONENTS}
          controls={false}
          linkSafety={{ enabled: false }}
          lineNumbers={false}
          className="space-y-3"
        >
          {streaming ? protectPartialCitation(shown) : shown}
        </Streamdown>
      </div>
    </CitationContext.Provider>
  );
}
