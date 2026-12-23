'use client';
// Kişisel uygulamanın kökü: durum (anahtar var mı), tema, sohbet listesi ve adres çubuğundaki
// `?sohbet=<id>` ile seçili sohbet. Anahtar yoksa tek adımlık kurulum ekranı açılır.
import { Alert, Button, IconButton, Loader, Sheet } from '@eda/ui';
import type { FileUIPart } from 'ai';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { type ConversationListItem, createApi, type Durum } from '../lib/api.ts';
import type { EdaUIMessage } from '../lib/chat-types.ts';
import { applyTheme, readTheme, type Theme } from '../lib/prefs.ts';
import { ChatScreen, type FirstMessage } from './chat/chat-screen.tsx';
import type { ComposerMode } from './chat/composer.tsx';
import { Home } from './chat/home.tsx';
import { SettingsDialog } from './settings/settings-dialog.tsx';
import { KeySetup } from './setup/key-setup.tsx';
import { Sidebar } from './shell/sidebar.tsx';

type Open =
  | { kind: 'home' }
  | { kind: 'loading'; id: string }
  | { kind: 'missing'; id: string }
  | { kind: 'chat'; id: string; messages: EdaUIMessage[]; first: FirstMessage | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function conversationIdFromUrl(search: string): string | null {
  const id = new URLSearchParams(search).get('sohbet');
  return id !== null && UUID.test(id) ? id : null;
}

function setUrl(id: string | null, replace = false) {
  const url = id === null ? '/' : `/?sohbet=${id}`;
  if (window.location.pathname + window.location.search === url) return;
  if (replace) window.history.replaceState(null, '', url);
  else window.history.pushState(null, '', url);
}

export function App() {
  const api = useMemo(() => createApi(), []);
  const [durum, setDurum] = useState<Durum | null>(null);
  const [durumError, setDurumError] = useState(false);
  const [items, setItems] = useState<ConversationListItem[] | null>(null);
  const [listError, setListError] = useState(false);
  const [open, setOpen] = useState<Open>({ kind: 'home' });
  const [theme, setTheme] = useState<Theme>('system');
  const [mode, setMode] = useState<ComposerMode>('fast');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);

  const refreshDurum = useCallback(() => {
    setDurumError(false);
    api
      .durum()
      .then(setDurum)
      .catch(() => setDurumError(true));
  }, [api]);

  const refreshList = useCallback(() => {
    api
      .listConversations()
      .then((l) => {
        setItems(l);
        setListError(false);
      })
      .catch(() => setListError(true));
  }, [api]);

  const openConversation = useCallback(
    (id: string | null, opts: { replace?: boolean } = {}) => {
      setNavOpen(false);
      setUrl(id, opts.replace);
      if (id === null) {
        setOpen({ kind: 'home' });
        return;
      }
      setOpen({ kind: 'loading', id });
      api
        .loadConversation(id)
        .then((c) => setOpen({ kind: 'chat', id, messages: c.messages, first: null }))
        .catch(() => setOpen({ kind: 'missing', id }));
    },
    [api],
  );

  useEffect(() => {
    const t = readTheme();
    setTheme(t);
    applyTheme(t);
    refreshDurum();
  }, [refreshDurum]);

  const ready = durum?.anahtar.configured === true;
  useEffect(() => {
    if (!ready) return;
    refreshList();
    openConversation(conversationIdFromUrl(window.location.search), { replace: true });
    const onPop = () =>
      openConversation(conversationIdFromUrl(window.location.search), {
        replace: true,
      });
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [ready, refreshList, openConversation]);

  // Ctrl/⌘ + Shift + O: yeni sohbet.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        openConversation(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openConversation]);

  const start = useCallback(
    async (text: string, files: FileUIPart[]) => {
      const { id } = await api.createConversation();
      setUrl(id);
      setOpen({ kind: 'chat', id, messages: [], first: { text, files } });
    },
    [api],
  );

  const remove = useCallback(
    async (id: string) => {
      await api.deleteConversation(id).catch(() => null);
      if (open.kind !== 'home' && open.id === id) openConversation(null);
      refreshList();
    },
    [api, open, openConversation, refreshList],
  );

  if (durumError) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-bg p-6">
        <Alert
          tone="danger"
          title="Uygulamaya ulaşılamadı"
          actions={
            <Button size="sm" variant="outline" onClick={refreshDurum}>
              Yeniden dene
            </Button>
          }
        >
          E.D.A. Hukuk penceresini kapatıp uygulamayı yeniden başlatın.
        </Alert>
      </main>
    );
  }
  if (durum === null) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-bg">
        <Loader label="Yükleniyor" />
      </main>
    );
  }
  if (!durum.anahtar.configured) {
    return <KeySetup api={api} onDone={refreshDurum} />;
  }

  const activeId = open.kind === 'home' ? null : open.id;
  const title =
    open.kind === 'home'
      ? 'Yeni sohbet'
      : (items?.find((c) => c.id === open.id)?.title ?? 'Sohbet');
  const sidebar = (
    <Sidebar
      items={items}
      activeId={activeId}
      loadError={listError}
      onNew={() => openConversation(null)}
      onOpen={(id) => openConversation(id)}
      onDelete={remove}
      onSettings={() => {
        setNavOpen(false);
        setSettingsOpen(true);
      }}
    />
  );

  return (
    <div className="relative flex h-dvh overflow-hidden bg-bg">
      <aside className="hidden w-sidebar shrink-0 md:block">{sidebar}</aside>
      <div className="flex min-w-0 flex-1 flex-col md:py-2 md:pr-2">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface md:rounded-lg md:border md:border-border md:shadow-1">
          <header className="flex h-topbar shrink-0 items-center gap-2 border-b border-border px-3 md:px-4">
            <IconButton
              icon="nav.menu"
              label="Gezinmeyi aç"
              className="md:hidden"
              onClick={() => setNavOpen(true)}
            />
            <h1 className="min-w-0 flex-1 truncate text-body-sm font-medium text-fg">{title}</h1>
            <IconButton
              icon={
                theme === 'dark' ? 'theme.dark' : theme === 'light' ? 'theme.light' : 'theme.system'
              }
              label="Temayı değiştir"
              onClick={() => {
                const next: Theme =
                  theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system';
                setTheme(next);
                applyTheme(next);
              }}
            />
          </header>
          <main id="icerik" className="flex min-h-0 flex-1 flex-col">
            {open.kind === 'home' && (
              <Home api={api} onStart={start} mode={mode} onModeChange={setMode} />
            )}
            {open.kind === 'loading' && (
              <div className="flex flex-1 items-center justify-center">
                <Loader label="Sohbet yükleniyor" />
              </div>
            )}
            {open.kind === 'missing' && (
              <div className="flex flex-1 items-center justify-center p-6">
                <Alert
                  tone="warning"
                  title="Sohbet bulunamadı"
                  actions={
                    <Button size="sm" variant="outline" onClick={() => openConversation(null)}>
                      Yeni sohbet
                    </Button>
                  }
                >
                  Bu sohbet silinmiş olabilir.
                </Alert>
              </div>
            )}
            {open.kind === 'chat' && (
              <ChatScreen
                key={open.id}
                api={api}
                conversationId={open.id}
                initialMessages={open.messages}
                firstMessage={open.first}
                mode={mode}
                onModeChange={setMode}
                onTurnFinished={refreshList}
                onOpenSettings={() => setSettingsOpen(true)}
              />
            )}
          </main>
        </div>
      </div>
      <Sheet
        open={navOpen}
        onOpenChange={setNavOpen}
        title="Gezinme"
        side="left"
        width="nav"
        labels={{ close: 'Kapat' }}
      >
        {sidebar}
      </Sheet>
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        api={api}
        durum={durum}
        theme={theme}
        onThemeChange={(t) => {
          setTheme(t);
          applyTheme(t);
        }}
        onChanged={refreshDurum}
      />
    </div>
  );
}
