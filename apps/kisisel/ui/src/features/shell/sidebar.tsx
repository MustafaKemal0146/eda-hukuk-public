'use client';
// Yan gezinme (kurumsal web kenar çubuğunun sade hâli): marka, yeni sohbet, geçmiş sohbetler,
// dilekçeler ve ayarlar. Büro, takvim, yönetim gibi kurumsal bölümler kişisel uygulamada yoktur.
import { AlertDialog, BrandMark, Icon, Kbd } from '@eda/ui';
import { type ReactNode, useState } from 'react';
import type { CaseListItem, ConversationListItem, DocumentListItem } from '../../lib/api.ts';

const DAY = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short' });

/** Dosyanın yakın tarihi: geçmişse kırmızı, 7 gün içindeyse sarı (Türkiye günü). */
function toneOf(iso: string): { dateTone?: 'danger' | 'warning' } {
  const t = dateTone(iso);
  return t ? { dateTone: t } : {};
}

function dateTone(iso: string): 'danger' | 'warning' | undefined {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  if (iso < today) return 'danger';
  const days = (Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  return days <= 7 ? 'warning' : undefined;
}

export function Sidebar({
  items,
  activeId,
  loadError,
  onNew,
  onOpen,
  onDelete,
  onSettings,
  documents,
  documentsError,
  activeDocumentId,
  onNewDocument,
  onOpenDocument,
  onDeleteDocument,
  archiveActive,
  onOpenArchive,
  cases,
  casesError,
  activeCaseId,
  onNewCase,
  onOpenCase,
}: {
  items: readonly ConversationListItem[] | null;
  activeId: string | null;
  loadError: boolean;
  onNew: () => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
  onSettings: () => void;
  documents: readonly DocumentListItem[] | null;
  documentsError: boolean;
  activeDocumentId: string | null;
  onNewDocument: () => void;
  onOpenDocument: (id: string) => void;
  onDeleteDocument: (id: string) => Promise<void>;
  archiveActive: boolean;
  onOpenArchive: () => void;
  cases: readonly CaseListItem[] | null;
  casesError: boolean;
  activeCaseId: string | null;
  onNewCase: () => void;
  onOpenCase: (id: string) => void;
}) {
  const [toDelete, setToDelete] = useState<{
    kind: 'chat' | 'doc';
    id: string;
    title: string;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);

  return (
    <nav aria-label="Ana gezinme" className="flex h-full flex-col">
      <div className="flex h-topbar shrink-0 items-center gap-2.5 px-3">
        <BrandMark size="sm" />
        <span className="truncate font-display text-title font-semibold tracking-tight text-fg">
          E.D.A. Hukuk
        </span>
        <span className="rounded-sm border border-border px-1.5 text-caption text-fg-muted">
          Kişisel
        </span>
      </div>
      <div className="flex flex-col gap-1 px-2 pb-2">
        <button
          type="button"
          onClick={onNew}
          aria-keyshortcuts="Control+Shift+O"
          className="flex min-h-control-md items-center gap-2 rounded-md border border-border bg-surface px-2.5 text-body-sm font-medium text-fg shadow-1 transition-colors duration-fast hover:bg-surface-sunken focus-visible:focus-ring"
        >
          <Icon icon="nav.new-chat" size="sm" className="text-fg-muted" />
          <span className="flex-1 text-left">Yeni sohbet</span>
          <Kbd>Ctrl ⇧ O</Kbd>
        </button>
        <a
          href="/?kararlar"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            onOpenArchive();
          }}
          aria-current={archiveActive ? 'page' : undefined}
          className={
            archiveActive
              ? 'flex min-h-sidebar-item items-center gap-2 rounded-md bg-primary-soft px-2.5 text-body-sm font-medium text-fg focus-visible:focus-ring-inset'
              : 'flex min-h-sidebar-item items-center gap-2 rounded-md px-2.5 text-body-sm text-fg-muted transition-colors duration-fast hover:bg-primary-soft hover:text-fg focus-visible:focus-ring-inset'
          }
        >
          <Icon icon="nav.decisions" size="sm" className="text-fg-muted" />
          <span className="flex-1">Kararlarım</span>
        </a>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 py-2">
        <HistorySection
          id="dosyalar"
          heading="Dava klasörleri"
          empty="Henüz dosya yok."
          failed="Dosyalar yüklenemedi."
          action={
            <button
              type="button"
              onClick={onNewCase}
              aria-label="Yeni dava klasörü"
              title="Yeni dava klasörü"
              className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-primary-soft hover:text-fg focus-visible:focus-ring"
            >
              <Icon icon="action.add" size="sm" />
            </button>
          }
          rows={
            cases?.map((c) => ({
              id: c.id,
              title: c.baslik,
              href: `/?dosya=${c.id}`,
              // Yaklaşan (veya kaçmış) tarih varsa o gösterilir: avukat için asıl bilgi budur.
              date: c.yakinTarih
                ? new Date(`${c.yakinTarih.date}T12:00:00`)
                : new Date(c.guncellendi),
              ...(c.yakinTarih
                ? {
                    dateTitle: `${c.yakinTarih.title} (${c.yakinTarih.kind === 'durusma' ? 'duruşma' : 'süre'})`,
                    ...toneOf(c.yakinTarih.date),
                  }
                : {}),
            })) ?? null
          }
          loadError={casesError}
          activeId={activeCaseId}
          deleteLabel=""
          onOpen={onOpenCase}
        />
        <HistorySection
          id="sohbetler"
          heading="Sohbetler"
          empty="Henüz sohbet yok."
          failed="Sohbetler yüklenemedi."
          rows={
            items?.map((c) => ({
              id: c.id,
              title: c.title ?? 'Yeni sohbet',
              href: `/?sohbet=${c.id}`,
              date: new Date(c.createdAt),
            })) ?? null
          }
          loadError={loadError}
          activeId={activeId}
          deleteLabel="Sohbeti sil"
          onOpen={onOpen}
          onDelete={(row) => setToDelete({ kind: 'chat', id: row.id, title: row.title })}
        />
        <HistorySection
          id="dilekceler"
          heading="Dilekçeler"
          empty="Henüz dilekçe yok."
          failed="Dilekçeler yüklenemedi."
          action={
            <button
              type="button"
              onClick={onNewDocument}
              aria-label="Yeni dilekçe"
              title="Yeni dilekçe"
              className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-primary-soft hover:text-fg focus-visible:focus-ring"
            >
              <Icon icon="action.add" size="sm" />
            </button>
          }
          rows={
            documents?.map((d) => ({
              id: d.id,
              title: d.baslik,
              href: `/?dilekce=${d.id}`,
              date: new Date(d.guncellendi),
            })) ?? null
          }
          loadError={documentsError}
          activeId={activeDocumentId}
          deleteLabel="Dilekçeyi sil"
          onOpen={onOpenDocument}
          onDelete={(row) => setToDelete({ kind: 'doc', id: row.id, title: row.title })}
        />
      </div>

      <div className="flex flex-col gap-1 border-t border-border px-2 py-2">
        <button
          type="button"
          onClick={onSettings}
          className="flex min-h-sidebar-item items-center gap-2.5 rounded-md px-2 text-left text-body-sm text-fg-muted transition-colors duration-fast hover:bg-primary-soft hover:text-fg focus-visible:focus-ring-inset"
        >
          <Icon icon="nav.settings" size="sm" className="text-fg-subtle" />
          Ayarlar
        </button>
        <p className="flex items-center gap-2 px-2 py-1 text-caption text-fg-subtle">
          <Icon icon="status.secure" size="sm" className="text-success" />
          Bu bilgisayarda çalışıyor
        </p>
      </div>

      <AlertDialog
        open={toDelete !== null}
        onOpenChange={(open) => {
          if (!open) setToDelete(null);
        }}
        title={toDelete?.kind === 'doc' ? 'Dilekçe silinsin mi?' : 'Sohbet silinsin mi?'}
        description={
          toDelete?.kind === 'doc'
            ? `"${toDelete.title}" bu bilgisayardan kalıcı olarak silinir.`
            : `"${toDelete?.title ?? 'Yeni sohbet'}" ve tüm mesajları bu bilgisayardan kalıcı olarak silinir.`
        }
        cancelLabel="Vazgeç"
        destructiveLabel="Sil"
        confirmLoading={deleting}
        confirmLoadingLabel="Siliniyor…"
        onConfirm={() => {
          if (!toDelete) return;
          setDeleting(true);
          const remove = toDelete.kind === 'doc' ? onDeleteDocument : onDelete;
          void remove(toDelete.id).finally(() => {
            setDeleting(false);
            setToDelete(null);
          });
        }}
      />
    </nav>
  );
}

type HistoryRow = {
  id: string;
  title: string;
  href: string;
  date: Date;
  dateTitle?: string;
  /** Tarih vurgusu: kaçmış süre kırmızı, yaklaşan sarı. */
  dateTone?: 'danger' | 'warning';
};

/** Geçmiş listesi (sohbetler, dilekçeler): bağlantı satırları, üzerine gelince silme düğmesi. */
function HistorySection({
  id,
  heading,
  empty,
  failed,
  action,
  rows,
  loadError,
  activeId,
  deleteLabel,
  onOpen,
  onDelete,
}: {
  id: string;
  heading: string;
  empty: string;
  failed: string;
  action?: ReactNode;
  rows: readonly HistoryRow[] | null;
  loadError: boolean;
  activeId: string | null;
  deleteLabel: string;
  onOpen: (id: string) => void;
  /** Verilmezse satırda silme düğmesi yok (ör. dava klasörü kendi ekranından silinir). */
  onDelete?: (row: HistoryRow) => void;
}) {
  return (
    <section aria-labelledby={id}>
      <div className="flex items-center justify-between gap-2 pr-1 pb-1 pl-2">
        <h2 id={id} className="text-caption text-fg-subtle">
          {heading}
        </h2>
        {action}
      </div>
      {loadError ? (
        <p role="alert" className="px-2 text-caption text-danger">
          {failed}
        </p>
      ) : rows === null ? null : rows.length === 0 ? (
        <p className="px-2 text-caption text-fg-subtle">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-px">
          {rows.map((r) => {
            const active = r.id === activeId;
            return (
              <li key={r.id} className="group relative">
                <a
                  href={r.href}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                    e.preventDefault();
                    onOpen(r.id);
                  }}
                  aria-current={active ? 'page' : undefined}
                  className={
                    active
                      ? 'flex min-h-sidebar-item items-center gap-2 rounded-md bg-primary-soft py-0 pr-10 pl-2 text-body-sm font-medium text-fg focus-visible:focus-ring-inset'
                      : 'flex min-h-sidebar-item items-center gap-2 rounded-md py-0 pr-10 pl-2 text-body-sm text-fg-muted transition-colors duration-fast hover:bg-primary-soft hover:text-fg focus-visible:focus-ring-inset'
                  }
                >
                  <span className="min-w-0 flex-1 truncate">{r.title}</span>
                  <span
                    title={r.dateTitle}
                    className={[
                      'shrink-0 text-caption',
                      r.dateTone === 'danger'
                        ? 'font-medium text-danger'
                        : r.dateTone === 'warning'
                          ? 'font-medium text-warning'
                          : 'text-fg-subtle',
                      onDelete ? 'group-hover:invisible group-focus-within:invisible' : '',
                    ].join(' ')}
                  >
                    {DAY.format(r.date)}
                  </span>
                </a>
                {onDelete && (
                  <button
                    type="button"
                    aria-label={`${deleteLabel}: ${r.title}`}
                    onClick={() => onDelete(r)}
                    className="absolute top-1/2 right-1 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-danger invisible hover:bg-danger-soft focus-visible:focus-ring group-focus-within:visible group-hover:visible pointer-coarse:visible"
                  >
                    <Icon icon="action.delete" size="sm" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
