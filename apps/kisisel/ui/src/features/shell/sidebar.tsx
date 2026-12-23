'use client';
// Yan gezinme (kurumsal web kenar çubuğunun sade hâli): marka, yeni sohbet, geçmiş sohbetler ve
// ayarlar. Büro, takvim, yönetim gibi kurumsal bölümler kişisel uygulamada yoktur.
import { AlertDialog, BrandMark, Icon, Kbd } from '@eda/ui';
import { useState } from 'react';
import type { ConversationListItem } from '../../lib/api.ts';

const DAY = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short' });

export function Sidebar({
  items,
  activeId,
  loadError,
  onNew,
  onOpen,
  onDelete,
  onSettings,
}: {
  items: readonly ConversationListItem[] | null;
  activeId: string | null;
  loadError: boolean;
  onNew: () => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
  onSettings: () => void;
}) {
  const [toDelete, setToDelete] = useState<ConversationListItem | null>(null);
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
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-2">
        <section aria-labelledby="sohbetler">
          <h2 id="sohbetler" className="px-2 pb-1 text-caption text-fg-subtle">
            Sohbetler
          </h2>
          {loadError ? (
            <p role="alert" className="px-2 text-caption text-danger">
              Sohbetler yüklenemedi.
            </p>
          ) : items === null ? null : items.length === 0 ? (
            <p className="px-2 text-caption text-fg-subtle">Henüz sohbet yok.</p>
          ) : (
            <ul className="flex flex-col gap-px">
              {items.map((c) => {
                const active = c.id === activeId;
                const title = c.title ?? 'Yeni sohbet';
                return (
                  <li key={c.id} className="group relative">
                    <a
                      href={`/?sohbet=${c.id}`}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                        e.preventDefault();
                        onOpen(c.id);
                      }}
                      aria-current={active ? 'page' : undefined}
                      className={
                        active
                          ? 'flex min-h-sidebar-item items-center gap-2 rounded-md bg-primary-soft py-0 pr-10 pl-2 text-body-sm font-medium text-fg focus-visible:focus-ring-inset'
                          : 'flex min-h-sidebar-item items-center gap-2 rounded-md py-0 pr-10 pl-2 text-body-sm text-fg-muted transition-colors duration-fast hover:bg-primary-soft hover:text-fg focus-visible:focus-ring-inset'
                      }
                    >
                      <span className="min-w-0 flex-1 truncate">{title}</span>
                      <span className="shrink-0 text-caption text-fg-subtle group-hover:invisible group-focus-within:invisible">
                        {DAY.format(new Date(c.createdAt))}
                      </span>
                    </a>
                    <button
                      type="button"
                      aria-label={`Sohbeti sil: ${title}`}
                      onClick={() => setToDelete(c)}
                      className="absolute top-1/2 right-1 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-danger invisible hover:bg-danger-soft focus-visible:focus-ring group-focus-within:visible group-hover:visible pointer-coarse:visible"
                    >
                      <Icon icon="action.delete" size="sm" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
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
        title="Sohbet silinsin mi?"
        description={`"${toDelete?.title ?? 'Yeni sohbet'}" ve tüm mesajları bu bilgisayardan kalıcı olarak silinir.`}
        cancelLabel="Vazgeç"
        destructiveLabel="Sil"
        confirmLoading={deleting}
        confirmLoadingLabel="Siliniyor…"
        onConfirm={() => {
          if (!toDelete) return;
          setDeleting(true);
          void onDelete(toDelete.id).finally(() => {
            setDeleting(false);
            setToDelete(null);
          });
        }}
      />
    </nav>
  );
}
