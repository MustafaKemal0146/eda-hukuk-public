'use client';
// Kişisel uygulamanın kökü: durum (anahtar var mı), tema, sohbet ve dilekçe listeleri, adres çubuğundaki
// `?sohbet=<id>` / `?dilekce=<id>` ile seçili ekran. Anahtar yoksa tek adımlık kurulum ekranı açılır.
import { Alert, Button, IconButton, Loader, Sheet } from '@eda/ui';
import type { FileUIPart } from 'ai';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  type CaseListItem,
  type ConversationListItem,
  createApi,
  type DecisionSource,
  type DocumentListItem,
  type Durum,
  type LoadedDocument,
} from '../lib/api.ts';
import type { EdaUIMessage } from '../lib/chat-types.ts';
import { applyTheme, readTheme, type Theme } from '../lib/prefs.ts';
import { CaseScreen } from './cases/case-screen.tsx';
import { ChatScreen, type FirstMessage } from './chat/chat-screen.tsx';
import type { ComposerMode } from './chat/composer.tsx';
import { Home } from './chat/home.tsx';
import { ArchiveScreen } from './decisions/archive-screen.tsx';
import { DecisionReader } from './decisions/decision-reader.tsx';
import { DocumentScreen } from './document/document-screen.tsx';
import { SettingsDialog } from './settings/settings-dialog.tsx';
import { KeySetup } from './setup/key-setup.tsx';
import { Sidebar } from './shell/sidebar.tsx';

type Open =
  | { kind: 'home' }
  | { kind: 'loading'; id: string }
  | { kind: 'missing'; id: string }
  | { kind: 'chat'; id: string; messages: EdaUIMessage[]; first: FirstMessage | null }
  | { kind: 'doc-loading'; id: string }
  | { kind: 'doc-missing'; id: string }
  | { kind: 'doc'; id: string; doc: LoadedDocument }
  | { kind: 'archive'; id: 'kararlar' }
  | { kind: 'case'; id: string }
  | {
      kind: 'decision';
      id: string;
      source: DecisionSource;
      documentId: string;
      /** Sohbetten açıldıysa yanıtın bu karara atfettiği alıntılar (okuyucuda vurgulanır). */
      quotes: readonly string[];
    };

type Route =
  | { kind: 'chat' | 'doc' | 'case'; id: string }
  | { kind: 'archive' }
  | { kind: 'decision'; source: DecisionSource; documentId: string }
  | null;

const DECISION_SOURCES: readonly DecisionSource[] = ['bedesten', 'anayasa', 'uyusmazlik'];
const DOCUMENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function conversationIdFromUrl(search: string): string | null {
  const id = new URLSearchParams(search).get('sohbet');
  return id !== null && UUID.test(id) ? id : null;
}

/** Adres çubuğundaki ekran: `?dilekce=` önce bakılır; geçersiz kimlik yok sayılır. */
export function routeFromUrl(search: string): Route {
  const params = new URLSearchParams(search);
  const karar = params.get('karar');
  if (karar !== null) {
    const slash = karar.indexOf('/');
    const source = karar.slice(0, slash) as DecisionSource;
    const documentId = karar.slice(slash + 1);
    if (slash > 0 && DECISION_SOURCES.includes(source) && DOCUMENT_ID.test(documentId)) {
      return { kind: 'decision', source, documentId };
    }
  }
  if (params.has('kararlar')) return { kind: 'archive' };
  const kase = params.get('dosya');
  if (kase !== null && UUID.test(kase)) return { kind: 'case', id: kase };
  const doc = params.get('dilekce');
  if (doc !== null && UUID.test(doc)) return { kind: 'doc', id: doc };
  const chat = conversationIdFromUrl(search);
  return chat === null ? null : { kind: 'chat', id: chat };
}

function urlOf(route: Route): string {
  if (route === null) return '/';
  switch (route.kind) {
    case 'doc':
      return `/?dilekce=${route.id}`;
    case 'chat':
      return `/?sohbet=${route.id}`;
    case 'archive':
      return '/?kararlar';
    case 'case':
      return `/?dosya=${route.id}`;
    case 'decision':
      return `/?karar=${route.source}/${encodeURIComponent(route.documentId)}`;
  }
}

function setUrl(route: Route, replace = false) {
  const url = urlOf(route);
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
  const [documents, setDocuments] = useState<DocumentListItem[] | null>(null);
  const [documentsError, setDocumentsError] = useState(false);
  const [cases, setCases] = useState<CaseListItem[] | null>(null);
  const [casesError, setCasesError] = useState(false);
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

  const refreshDocuments = useCallback(() => {
    api
      .listDocuments()
      .then((l) => {
        setDocuments(l);
        setDocumentsError(false);
      })
      .catch(() => setDocumentsError(true));
  }, [api]);

  const refreshCases = useCallback(() => {
    api
      .listCases()
      .then((l) => {
        setCases(l);
        setCasesError(false);
      })
      .catch(() => setCasesError(true));
  }, [api]);

  const openCase = useCallback((id: string, opts: { replace?: boolean } = {}) => {
    setNavOpen(false);
    setUrl({ kind: 'case', id }, opts.replace);
    setOpen({ kind: 'case', id });
  }, []);

  const openDocument = useCallback(
    (id: string, opts: { replace?: boolean; loaded?: LoadedDocument } = {}) => {
      setNavOpen(false);
      setUrl({ kind: 'doc', id }, opts.replace);
      if (opts.loaded) {
        setOpen({ kind: 'doc', id, doc: opts.loaded });
        return;
      }
      setOpen({ kind: 'doc-loading', id });
      api
        .loadDocument(id)
        .then((doc) => setOpen({ kind: 'doc', id, doc }))
        .catch(() => setOpen({ kind: 'doc-missing', id }));
    },
    [api],
  );

  const openArchive = useCallback((opts: { replace?: boolean } = {}) => {
    setNavOpen(false);
    setUrl({ kind: 'archive' }, opts.replace);
    setOpen({ kind: 'archive', id: 'kararlar' });
  }, []);

  const openDecision = useCallback(
    (
      source: DecisionSource,
      documentId: string,
      opts: { replace?: boolean; quotes?: readonly string[] } = {},
    ) => {
      setNavOpen(false);
      setUrl({ kind: 'decision', source, documentId }, opts.replace);
      setOpen({
        kind: 'decision',
        id: `${source}:${documentId}`,
        source,
        documentId,
        quotes: opts.quotes ?? [],
      });
    },
    [],
  );

  const openConversation = useCallback(
    (id: string | null, opts: { replace?: boolean } = {}) => {
      setNavOpen(false);
      setUrl(id === null ? null : { kind: 'chat', id }, opts.replace);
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
    refreshDocuments();
    refreshCases();
    const go = () => {
      const route = routeFromUrl(window.location.search);
      if (route?.kind === 'doc') openDocument(route.id, { replace: true });
      else if (route?.kind === 'case') openCase(route.id, { replace: true });
      else if (route?.kind === 'archive') openArchive({ replace: true });
      else if (route?.kind === 'decision') {
        openDecision(route.source, route.documentId, { replace: true });
      } else openConversation(route?.id ?? null, { replace: true });
    };
    go();
    window.addEventListener('popstate', go);
    return () => window.removeEventListener('popstate', go);
  }, [
    ready,
    refreshList,
    refreshDocuments,
    openConversation,
    openDocument,
    openArchive,
    openDecision,
  ]);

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
      setUrl({ kind: 'chat', id });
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

  const newCase = useCallback(async () => {
    const c = await api.createCase();
    refreshCases();
    openCase(c.id);
  }, [api, refreshCases, openCase]);

  const startCaseChat = useCallback(
    async (caseId: string) => {
      const { id } = await api.createConversation({ dosyaId: caseId });
      setUrl({ kind: 'chat', id });
      setOpen({ kind: 'chat', id, messages: [], first: null });
    },
    [api],
  );

  const newDocument = useCallback(
    async (input: { baslik?: string; markdown?: string; dosyaId?: string } = {}) => {
      const doc = await api.createDocument(input);
      refreshDocuments();
      openDocument(doc.id, { loaded: doc });
    },
    [api, refreshDocuments, openDocument],
  );

  const removeDocument = useCallback(
    async (id: string) => {
      await api.deleteDocument(id).catch(() => null);
      if (open.kind !== 'home' && open.id === id) openConversation(null);
      refreshDocuments();
    },
    [api, open, openConversation, refreshDocuments],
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

  const isDoc = open.kind === 'doc' || open.kind === 'doc-loading' || open.kind === 'doc-missing';
  const isDecision = open.kind === 'archive' || open.kind === 'decision';
  const isCase = open.kind === 'case';
  const activeId = open.kind === 'home' || isDoc || isDecision || isCase ? null : open.id;
  const activeDocumentId = isDoc ? open.id : null;
  const title =
    open.kind === 'home'
      ? 'Yeni sohbet'
      : isCase
        ? (cases?.find((c) => c.id === open.id)?.baslik ?? 'Dava klasörü')
        : isDecision
          ? open.kind === 'archive'
            ? 'Kararlarım'
            : 'Karar'
          : isDoc
            ? (documents?.find((d) => d.id === open.id)?.baslik ?? 'Dilekçe')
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
      documents={documents}
      documentsError={documentsError}
      activeDocumentId={activeDocumentId}
      onNewDocument={() => void newDocument()}
      onOpenDocument={(id) => openDocument(id)}
      onDeleteDocument={removeDocument}
      archiveActive={isDecision}
      onOpenArchive={() => openArchive()}
      cases={cases}
      casesError={casesError}
      activeCaseId={isCase ? open.id : null}
      onNewCase={() => void newCase()}
      onOpenCase={(id) => openCase(id)}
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
                onOpenDecision={(source, documentId, quotes) =>
                  openDecision(source, documentId, { quotes })
                }
                onToDocument={(markdown) => {
                  // Dilekçe adı sohbetin adından; sohbet henüz adsızsa sunucu metnin ilk satırını alır.
                  const chatTitle = items?.find((c) => c.id === open.id)?.title;
                  return newDocument(chatTitle ? { baslik: chatTitle, markdown } : { markdown });
                }}
              />
            )}
            {open.kind === 'doc-loading' && (
              <div className="flex flex-1 items-center justify-center">
                <Loader label="Dilekçe yükleniyor" />
              </div>
            )}
            {open.kind === 'doc-missing' && (
              <div className="flex flex-1 items-center justify-center p-6">
                <Alert
                  tone="warning"
                  title="Dilekçe bulunamadı"
                  actions={
                    <Button size="sm" variant="outline" onClick={() => void newDocument()}>
                      Yeni dilekçe
                    </Button>
                  }
                >
                  Bu dilekçe silinmiş olabilir.
                </Alert>
              </div>
            )}
            {open.kind === 'case' && (
              <CaseScreen
                key={open.id}
                api={api}
                caseId={open.id}
                onChanged={refreshCases}
                onDeleted={() => {
                  refreshCases();
                  openConversation(null);
                }}
                onOpenConversation={(id) => openConversation(id)}
                onOpenDocument={(id) => openDocument(id)}
                onStartChat={startCaseChat}
                onNewDocument={(caseId, title) => newDocument({ baslik: title, dosyaId: caseId })}
              />
            )}
            {open.kind === 'archive' && (
              <ArchiveScreen api={api} onOpen={(source, id) => openDecision(source, id)} />
            )}
            {open.kind === 'decision' && (
              <DecisionReader
                key={open.id}
                api={api}
                source={open.source}
                documentId={open.documentId}
                quotes={open.quotes}
                onBack={() => {
                  if (window.history.length > 1) window.history.back();
                  else openArchive();
                }}
                onDeleted={() => openArchive({ replace: true })}
              />
            )}
            {open.kind === 'doc' && (
              <DocumentScreen
                key={open.id}
                api={api}
                initial={open.doc}
                onSaved={refreshDocuments}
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
