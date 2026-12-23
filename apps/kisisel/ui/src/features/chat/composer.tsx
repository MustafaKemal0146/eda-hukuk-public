'use client';
// İstem kutusu (kurumsal web istem kutusunun sade hâli): Enter gönderir, Shift+Enter yeni satır.
// Hızlı = Claude Haiku, Derin = Claude Sonnet (kullanıcının kendi Anthropic anahtarıyla).
import type { ModelAlias } from '@eda/contracts/stream';
import { IconButton, SegmentedControl, Textarea } from '@eda/ui';
import { useId, useState } from 'react';

export type ComposerMode = 'fast' | 'deep';

export const ALIAS_BY_MODE = {
  fast: 'edai-flash',
  deep: 'edai-pro',
} as const satisfies Record<ComposerMode, ModelAlias>;

export function Composer({
  onSubmit,
  onStop,
  busy = false,
  mode,
  onModeChange,
  autoFocus = false,
  initialText = '',
  placeholder = 'Hukuki uyuşmazlığı, kanun maddesini veya sorunuzu yazın',
}: {
  onSubmit: (text: string) => void | Promise<void>;
  onStop?: () => void;
  busy?: boolean;
  mode: ComposerMode;
  onModeChange: (mode: ComposerMode) => void;
  autoFocus?: boolean;
  initialText?: string;
  placeholder?: string;
}) {
  const id = useId();
  const [text, setText] = useState(initialText);
  const empty = text.trim() === '';

  const submit = () => {
    if (empty || busy) return;
    const value = text.trim();
    setText('');
    void onSubmit(value);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="rounded-xl border border-border bg-surface shadow-2 transition-colors duration-fast focus-within:border-border-strong"
    >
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
        bare
        className="min-h-20 px-4 pt-3.5 text-body"
      />
      <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2.5">
        <span className="px-1.5 text-caption text-fg-subtle">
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
              label="Gönder"
              variant="primary"
              disabled={empty || busy}
              aria-keyshortcuts="Enter"
              className="disabled:border-disabled-bg disabled:bg-disabled-bg disabled:shadow-none"
            />
          )}
        </div>
      </div>
    </form>
  );
}
