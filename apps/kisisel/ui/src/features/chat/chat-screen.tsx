'use client';
// Sohbet ekranı: AI SDK `useChat` ile UI Message Stream'i tüketir (kurumsal web ile aynı akış
// sözleşmesi). Geçici `data-pipeline` olayları çalışma satırına, kalıcı parçalar mesaja yazılır.
// Kaynak çipine tıklanınca sağdaki kaynak panelinde ilgili künye öne çıkar.
import { useChat } from '@ai-sdk/react';
import { scopeToRequest } from '@eda/contracts/scope';
import type { SourceItem } from '@eda/contracts/stream';
import {
  type ChatTurnRequest,
  dataPartSchemas,
  MessageMetadata,
  type ModelAlias,
} from '@eda/contracts/stream';
import { type CopyOptions, serializeForCopy } from '@eda/legal/citation-tags';
import { Alert, Badge, Button, EnvironmentStrip, Icon, Loader } from '@eda/ui';
import { ConversationView, Message, MessageActions, ReasoningBlock } from '@eda/ui/ai-elements';
import { DefaultChatTransport, type FileUIPart } from 'ai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Api, DecisionSource } from '../../lib/api.ts';
import { turnUrl } from '../../lib/api.ts';
import {
  conversationSources,
  conversationStatuses,
  decisionKeyOf,
  type EdaUIMessage,
  maskedCountOf,
  messageCitations,
  messageNotices,
  messageSources,
  quotesByRef,
  splitMessageText,
  userText,
} from '../../lib/chat-types.ts';
import { citationWarnings, istanbulToday } from '../../lib/sources.ts';
import { attachmentIdsOf, useAttachments } from './attachments.ts';
import { ALIAS_BY_MODE, Composer, type ComposerMode } from './composer.tsx';
import { type CitationContextValue, MessageContent } from './message-content.tsx';
import { SourcesPanel } from './sources-panel.tsx';

const TIME = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });

function aliasOf(body: unknown): ModelAlias {
  if (typeof body === 'object' && body !== null && 'alias' in body) {
    const a = (body as { alias: unknown }).alias;
    if (a === 'edai-pro' || a === 'edai-flash') return a;
  }
  return 'edai-flash';
}

const SCOPE = { ...scopeToRequest(null), chamber: null, dateFrom: null, dateTo: null };

export function buildTurnRequest(
  messages: readonly EdaUIMessage[],
  alias: ModelAlias,
): ChatTurnRequest {
  const last = messages.at(-1);
  if (last?.role !== 'user') throw new Error('Gönderilecek kullanıcı mesajı bulunamadı.');
  return {
    trigger: 'submit-message',
    message: { id: last.id, role: 'user', parts: [{ type: 'text', text: userText(last) }] },
    regenerateMessageId: null,
    replaceFromMessageId: null,
    alias,
    mode: 'chat',
    scope: SCOPE,
    attachments: attachmentIdsOf(last.parts),
    mentions: [],
    documentId: null,
    documentBaseVersion: null,
    liveSearch: false,
  };
}

export type FirstMessage = { text: string; files: FileUIPart[] };

export function buildRegenerate(alias: ModelAlias, messageId: string | null): ChatTurnRequest {
  return {
    trigger: 'regenerate-message',
    message: null,
    regenerateMessageId: messageId,
    replaceFromMessageId: null,
    alias,
    mode: 'chat',
    scope: SCOPE,
    attachments: [],
    mentions: [],
    documentId: null,
    documentBaseVersion: null,
    liveSearch: false,
  };
}

/** Akış hatası: sunucu hata zarfı (JSON) gövde metni olarak gelir; okunamazsa genel ileti. */
export function turnErrorOf(err: unknown): { code: string | null; message: string } {
  const generic = 'Yanıt alınamadı. Bağlantınızı ve API anahtarınızı kontrol edip yeniden deneyin.';
  if (!(err instanceof Error)) return { code: null, message: generic };
  try {
    const body = JSON.parse(err.message) as { error?: { code?: unknown; message?: unknown } };
    const code = typeof body.error?.code === 'string' ? body.error.code : null;
    const message =
      typeof body.error?.message === 'string' && body.error.message !== ''
        ? body.error.message
        : generic;
    return { code, message };
  } catch {
    return { code: null, message: err.message.trim() !== '' ? err.message : generic };
  }
}

/** Yanıtın kendi künye/alıntı uyarıları ve etiketsiz künye taraması (kopyala, dilekçeye aktar). */
export function copyOptions(message: EdaUIMessage, now: Date = new Date()): CopyOptions {
  return {
    warnings: citationWarnings(messageCitations(message)),
    untaggedKunyeToday: istanbulToday(now),
  };
}

function newId(): string {
  return crypto.randomUUID();
}

export function ChatScreen({
  api,
  conversationId,
  initialMessages,
  firstMessage,
  mode,
  onModeChange,
  onTurnFinished,
  onOpenSettings,
  onOpenDecision,
  onToDocument,
}: {
  api: Api;
  conversationId: string;
  initialMessages: EdaUIMessage[];
  /** Ana sayfadan gelen ilk mesaj (ve ekleri): ekran açılınca bir kez gönderilir. */
  firstMessage: FirstMessage | null;
  mode: ComposerMode;
  onModeChange: (mode: ComposerMode) => void;
  onTurnFinished: () => void;
  onOpenSettings: () => void;
  /** Kaynak panelinden kararı okuyucuda açar; yanıtın o karara atfettiği alıntılar vurgulanır. */
  onOpenDecision?: (source: DecisionSource, documentId: string, quotes: string[]) => void;
  /** Yanıtı yeni bir dilekçe olarak açar (atıflar künye metniyle). */
  onToDocument: (markdown: string) => Promise<void>;
}) {
  const [pipelineLabel, setPipelineLabel] = useState<string | null>(null);
  const [turnError, setTurnError] = useState<{ code: string | null; message: string } | null>(null);
  const [activeRef, setActiveRef] = useState<string | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const [panelOpen, setPanelOpen] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const stopRequested = useRef(false);

  const transport = useMemo(
    () =>
      new DefaultChatTransport<EdaUIMessage>({
        api: turnUrl(conversationId),
        credentials: 'same-origin',
        prepareSendMessagesRequest: ({ messages, body, trigger, messageId }) => ({
          body:
            trigger === 'regenerate-message'
              ? buildRegenerate(aliasOf(body), messageId ?? null)
              : buildTurnRequest(messages, aliasOf(body)),
        }),
      }),
    [conversationId],
  );

  const chat = useChat<EdaUIMessage>({
    id: conversationId,
    messages: initialMessages,
    generateId: newId,
    transport,
    messageMetadataSchema: MessageMetadata,
    dataPartSchemas,
    throttle: 50,
    onData: (part) => {
      if (part.type === 'data-pipeline') setPipelineLabel(part.data.label);
    },
    onFinish: () => {
      setPipelineLabel(null);
      stopRequested.current = false;
      onTurnFinished();
    },
    onError: (err) => {
      setPipelineLabel(null);
      if (stopRequested.current) return;
      setTurnError(turnErrorOf(err));
    },
  });
  const { messages, status, sendMessage, regenerate, stop } = chat;
  const busy = status === 'submitted' || status === 'streaming';
  const alias = ALIAS_BY_MODE[mode];

  const attachments = useAttachments(api);
  const send = useCallback(
    async (text: string, files: FileUIPart[] = []) => {
      setTurnError(null);
      await sendMessage(files.length > 0 ? { text, files } : { text }, { body: { alias } });
    },
    [sendMessage, alias],
  );

  // İlk mesaj bir kez gönderilir (StrictMode'un çift efekti de dahil).
  const firstSent = useRef(false);
  useEffect(() => {
    if (firstMessage === null || firstSent.current) return;
    firstSent.current = true;
    void send(firstMessage.text, firstMessage.files);
  }, [firstMessage, send]);

  const onStop = useCallback(() => {
    stopRequested.current = true;
    const last = messages.at(-1);
    if (last?.role === 'assistant') void api.stopTurn(conversationId, last.id).catch(() => null);
    void stop();
  }, [api, conversationId, messages, stop]);

  const sourceMap = useMemo(() => conversationSources(messages), [messages]);
  const statuses = useMemo(() => conversationStatuses(messages), [messages]);
  const quotes = useMemo(() => quotesByRef(messages), [messages]);
  const allSources = useMemo(() => [...sourceMap.values()], [sourceMap]);
  const citations: CitationContextValue = useMemo(
    () => ({
      sources: sourceMap,
      statuses,
      onActivate: (ref: string) => {
        setPanelOpen(true);
        setActiveRef(ref);
        setFocusTick((n) => n + 1);
      },
    }),
    [sourceMap, statuses],
  );

  const [exportingId, setExportingId] = useState<string | null>(null);

  const copy = async (message: EdaUIMessage) => {
    const { answer } = splitMessageText(message);
    try {
      await navigator.clipboard.writeText(
        serializeForCopy(answer, sourceMap, 'Kaynaklar', copyOptions(message)),
      );
      setCopiedId(message.id);
      window.setTimeout(() => setCopiedId((id) => (id === message.id ? null : id)), 1800);
    } catch {
      setCopiedId(null);
    }
  };

  const lastId = messages.at(-1)?.id;
  // Simülasyon (yalnız geliştirme deneme sunucusu): gerçek ürün bu bildirimi hiç üretmez.
  const simulation = messages.some((m) => messageNotices(m).some((n) => n.code === 'simulation'));
  const showPanel = panelOpen && allSources.length > 0;

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {simulation && (
          <EnvironmentStrip title="Simülasyon">
            Yanıtlar örnek senaryodan üretilir; gerçek yapay zekâ kullanılmaz.
          </EnvironmentStrip>
        )}
        <ConversationView
          label="Sohbet"
          labels={{ scrollToLatest: 'En son yanıta git' }}
          className="min-h-0 flex-1"
        >
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 md:px-6">
            {messages.map((m) => {
              if (m.role === 'user') {
                return (
                  <Message key={m.id} from="user" label="Sizin mesajınız">
                    {m.parts.some((p) => p.type === 'file') && (
                      <ul aria-label="Ekler" className="mb-1.5 flex flex-wrap gap-1.5">
                        {m.parts.map((p, i) =>
                          p.type === 'file' ? (
                            <li
                              key={i}
                              className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-1 text-caption text-fg"
                            >
                              <Icon
                                icon={
                                  p.mediaType.startsWith('image/')
                                    ? 'control.camera'
                                    : 'nav.documents'
                                }
                                size="sm"
                                className="shrink-0 text-fg-subtle"
                              />
                              <span className="truncate">{p.filename ?? 'Ek'}</span>
                            </li>
                          ) : null,
                        )}
                      </ul>
                    )}
                    <p className="whitespace-pre-wrap">{userText(m)}</p>
                  </Message>
                );
              }
              if (m.role !== 'assistant') return null;
              const streaming = busy && m.id === lastId;
              const { notes, answer } = splitMessageText(m);
              const masked = maskedCountOf(m);
              const sourceCount = messageSources(m).length;
              const started = m.metadata?.startedAt;
              const stopped = m.metadata?.status === 'stopped';
              return (
                <Message
                  key={m.id}
                  from="assistant"
                  label="E.D.A. yanıtı"
                  header={
                    <>
                      <span className="font-medium text-fg">E.D.A.</span>
                      {started !== undefined && <span>{TIME.format(new Date(started))}</span>}
                      {m.metadata?.modelLabel && <span>· {m.metadata.modelLabel}</span>}
                      {masked > 0 && (
                        <Badge tone="success" icon="status.secure" size="sm">
                          {masked} kişisel veri maskelendi
                        </Badge>
                      )}
                    </>
                  }
                  footer={
                    !streaming && answer !== '' ? (
                      <div className="flex flex-wrap items-center gap-2">
                        {sourceCount > 0 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            leadingIcon="nav.decisions"
                            onClick={() => setPanelOpen(true)}
                          >
                            {sourceCount} kaynak
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          leadingIcon="nav.documents"
                          loading={exportingId === m.id}
                          onClick={() => {
                            setExportingId(m.id);
                            // Atıf etiketleri künye metnine çevrilir; kaynaklar sonda liste olarak kalır. Sohbetteki
                            // künye/alıntı uyarıları metne `[KONTROL EDİN: …]` olarak taşınır.
                            void onToDocument(
                              serializeForCopy(
                                answer,
                                sourceMap,
                                '## Dayanılan kaynaklar',
                                copyOptions(m),
                              ),
                            ).finally(() => setExportingId(null));
                          }}
                        >
                          Dilekçeye aktar
                        </Button>
                        <MessageActions
                          className="ml-auto"
                          labels={{
                            group: 'Yanıt eylemleri',
                            copy: copiedId === m.id ? 'Kopyalandı' : 'Yanıtı kopyala',
                            regenerate: 'Yeniden üret',
                            like: '',
                            dislike: '',
                            export: '',
                          }}
                          onCopy={() => void copy(m)}
                          {...(m.id === lastId
                            ? {
                                onRegenerate: () =>
                                  void regenerate({ messageId: m.id, body: { alias } }),
                              }
                            : {})}
                        />
                      </div>
                    ) : undefined
                  }
                >
                  {notes.length > 0 && (
                    <ReasoningBlock summary={`Çalışma notları (${notes.length})`}>
                      <ul className="list-disc space-y-1 pl-5">
                        {notes.map((n, i) => (
                          <li key={i}>{n}</li>
                        ))}
                      </ul>
                    </ReasoningBlock>
                  )}
                  {answer !== '' ? (
                    <MessageContent text={answer} streaming={streaming} citations={citations} />
                  ) : streaming ? (
                    <Loader label={pipelineLabel ?? 'Hazırlanıyor'} size="sm" />
                  ) : null}
                  {streaming && answer !== '' && pipelineLabel && (
                    <p className="text-caption text-fg-subtle" aria-live="polite">
                      {pipelineLabel}
                    </p>
                  )}
                  {stopped && <p className="text-caption text-fg-subtle">Yanıt durduruldu.</p>}
                </Message>
              );
            })}
            {turnError && (
              <Alert
                tone="danger"
                title="Yanıt alınamadı"
                actions={
                  turnError.code === 'AI_POLICY_NO_PROVIDER' ? (
                    <Button size="sm" variant="outline" onClick={onOpenSettings}>
                      Ayarları aç
                    </Button>
                  ) : undefined
                }
              >
                {turnError.message}
              </Alert>
            )}
          </div>
        </ConversationView>
        <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pb-4 md:px-6">
          <Composer
            onSubmit={send}
            onStop={onStop}
            busy={busy}
            mode={mode}
            onModeChange={onModeChange}
            attachments={attachments}
            autoFocus
          />
          <p className="mt-2 text-center text-caption text-fg-subtle">
            E.D.A. Hukuk mesleki araştırma ve taslak aracıdır; nihai hukuki tavsiye yerine geçmez.
            Emsal ve mevzuat sonuçlarını kontrol ediniz.
          </p>
        </div>
      </div>
      {showPanel && (
        <div className="hidden w-[22rem] shrink-0 lg:flex xl:w-[24rem]">
          <SourcesPanel
            sources={allSources}
            statuses={statuses}
            {...(onOpenDecision
              ? {
                  onReadDecision: (s: SourceItem) => {
                    const key = decisionKeyOf(s);
                    if (key) onOpenDecision(key.source, key.documentId, quotes.get(s.ref) ?? []);
                  },
                }
              : {})}
            activeRef={activeRef}
            focusTick={focusTick}
            onClose={() => setPanelOpen(false)}
          />
        </div>
      )}
    </div>
  );
}
