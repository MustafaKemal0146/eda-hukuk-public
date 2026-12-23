'use client';
// İstem kutusu (kurumsal web istem kutusunun sade hâli): Enter gönderir, Shift+Enter yeni satır.
// Ek: düğme, sürükle-bırak veya ekran görüntüsü yapıştırma (resimdeki yazı OCR ile okunur).
// Hızlı = Claude Haiku, Derin = Claude Sonnet (kullanıcının kendi Anthropic anahtarıyla).
import type { ModelAlias } from '@eda/contracts/stream';
import { cn, Icon, IconButton, Loader, SegmentedControl, Textarea } from '@eda/ui';
import type { FileUIPart } from 'ai';
import { useEffect, useId, useRef, useState } from 'react';
import { ATTACHMENT_ACCEPT, type Attachments, pastedName, toFilePart } from './attachments.ts';

export type ComposerMode = 'fast' | 'deep';

export const ALIAS_BY_MODE = {
  fast: 'edai-flash',
  deep: 'edai-pro',
} as const satisfies Record<ComposerMode, ModelAlias>;

/** Yalnız ek gönderilirse kullanılan soru (boş mesaj gönderilmez). */
export const DEFAULT_ATTACHMENT_PROMPT =
  'Ekteki belgeyi inceleyip özetler misin? Önemli tarihleri, tarafları ve dikkat edilmesi gereken noktaları belirt.';

export function Composer({
  onSubmit,
  onStop,
  busy = false,
  mode,
  onModeChange,
  attachments,
  autoFocus = false,
  initialText = '',
  openPickerSignal = 0,
  placeholder = 'Hukuki uyuşmazlığı, kanun maddesini veya sorunuzu yazın',
}: {
  onSubmit: (text: string, files: FileUIPart[]) => void | Promise<void>;
  onStop?: () => void;
  busy?: boolean;
  mode: ComposerMode;
  onModeChange: (mode: ComposerMode) => void;
  attachments?: Attachments;
  autoFocus?: boolean;
  initialText?: string;
  /** Değiştiğinde dosya seçici açılır (ör. "Sözleşme analizi" hızlı başlangıcı). */
  openPickerSignal?: number;
  placeholder?: string;
}) {
  const id = useId();
  const [text, setText] = useState(initialText);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const items = attachments?.items ?? [];
  const ready = attachments?.ready ?? [];
  const uploading = attachments?.uploading ?? false;
  const empty = text.trim() === '' && ready.length === 0;

  useEffect(() => {
    if (openPickerSignal > 0) fileRef.current?.click();
  }, [openPickerSignal]);

  const submit = () => {
    if (empty || busy || uploading) return;
    const value = text.trim() === '' ? DEFAULT_ATTACHMENT_PROMPT : text.trim();
    const files = ready.map(toFilePart);
    setText('');
    attachments?.clear();
    void onSubmit(value, files);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onDragOver={(e) => {
        if (!attachments || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!attachments) return;
        e.preventDefault();
        setDragging(false);
        const files = [...e.dataTransfer.files];
        if (files.length > 0) attachments.add(files);
      }}
      className={cn(
        'relative rounded-xl border bg-surface shadow-2 transition-colors duration-fast focus-within:border-border-strong',
        dragging ? 'border-primary bg-primary-soft' : 'border-border',
      )}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-xl text-body-sm font-medium text-fg">
          <Icon icon="control.upload" size="sm" />
          Belgeyi buraya bırakın
        </div>
      )}
      <label htmlFor={id} className="sr-only">
        Mesajınız
      </label>
      <Textarea
        id={id}
        autoGrow
        maxRows={10}
        rows={2}
        autoFocus={autoFocus}
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
        onPaste={(e) => {
          if (!attachments) return;
          const images = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
          if (images.length === 0) return;
          e.preventDefault();
          const now = new Date();
          attachments.add(
            images.map((f) => new File([f], pastedName(now, f.type), { type: f.type })),
          );
        }}
        bare
        className={cn('min-h-20 px-4 pt-3.5 text-body', dragging && 'opacity-30')}
      />
      {items.length > 0 && (
        <ul aria-label="Ekler" aria-live="polite" className="flex flex-col gap-1.5 px-2.5 pb-2">
          {items.map((a) => (
            <li
              key={a.localId}
              className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-surface-sunken px-2.5 py-1.5"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Icon
                  icon={a.image ? 'control.camera' : 'nav.documents'}
                  size="sm"
                  className="shrink-0 text-fg-subtle"
                />
                <span className="min-w-0 flex-1 truncate text-body-sm text-fg">{a.name}</span>
                {a.phase === 'uploading' && (
                  <Loader size="sm" label={a.image ? 'Yazı okunuyor' : 'Metin çıkarılıyor'} />
                )}
                {a.phase === 'ready' && a.file && (
                  <span className="shrink-0 text-caption text-fg-subtle">
                    {a.file.ocr
                      ? 'Yazı okundu'
                      : a.file.pageCount
                        ? `${a.file.pageCount} sayfa`
                        : 'Hazır'}
                  </span>
                )}
                <IconButton
                  icon="action.close"
                  size="sm"
                  label={`Eki kaldır: ${a.name}`}
                  onClick={() => attachments?.remove(a.localId)}
                />
              </div>
              {a.error && (
                <p role="alert" className="text-caption text-danger">
                  {a.error}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2.5">
        {attachments && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept={ATTACHMENT_ACCEPT}
              multiple
              hidden
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                if (files.length > 0) attachments.add(files);
              }}
            />
            <IconButton
              icon="action.attach"
              label="Belge veya resim ekle"
              title="PDF, Word, metin veya resim (en çok 25 MB). Ekran görüntüsünü yapıştırabilirsiniz."
              onClick={() => fileRef.current?.click()}
            />
          </>
        )}
        <span className="hidden px-1.5 text-caption text-fg-subtle sm:inline">
          <kbd className="font-mono">Enter</kbd> gönderir · <kbd className="font-mono">Shift</kbd>+
          <kbd className="font-mono">Enter</kbd> yeni satır
        </span>
        <div className="ml-auto flex items-center gap-2">
          <SegmentedControl
            label="Yanıt modu"
            value={mode}
            onValueChange={onModeChange}
            options={[
              { value: 'fast', label: 'Hızlı' },
              { value: 'deep', label: 'Derin' },
            ]}
          />
          {busy && onStop ? (
            <IconButton icon="action.stop" label="Durdur" variant="outline" onClick={onStop} />
          ) : (
            <IconButton
              type="submit"
              icon="action.send"
              label={uploading ? 'Ek yükleniyor' : 'Gönder'}
              variant="primary"
              disabled={empty || busy || uploading}
              aria-keyshortcuts="Enter"
              className="disabled:border-disabled-bg disabled:bg-disabled-bg disabled:shadow-none"
            />
          )}
        </div>
      </div>
    </form>
  );
}
