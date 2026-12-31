'use no memo';
'use client';
// Dilekçe ekranı: başlık, Word benzeri araç çubuğu ve A4 kâğıt üzerinde editör (kurumsal editörle aynı
// kapalı şema, `@eda/editor`). Her değişiklik kısa bir beklemeden sonra kendiliğinden kaydedilir; kayıt
// sürüm (`rev`) taşır, başka pencerede değiştirilmiş dilekçe sessizce ezilmez. React Compiler bu dosyada
// kapalıdır: `useEditor` kendi abonelik modelini yönetir.
import { FONT_CSS } from '@eda/editor/office';
import { buildEditorExtensions, docLayoutOf } from '@eda/editor/schema';
import { Alert, Button, Input } from '@eda/ui';
import type { JSONContent } from '@tiptap/core';
import { type Editor, EditorContent, useEditor } from '@tiptap/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type Api,
  ApiError,
  type DocJson,
  type LoadedDocument,
  type PrecheckResult,
  wordUrl,
} from '../../lib/api.ts';
import { EMPTY_FORMAT, FormatToolbar, formatStateOf, sameFormat } from './format-toolbar.tsx';
import { PrecheckClean, PrecheckPanel } from './precheck-panel.tsx';
import { revealText } from './reveal.ts';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict' | 'invalid';

const SAVE_DELAY_MS = 800;
const PAPER_PX = 794; // 210 mm, 96 dpi

const SAVE_TEXT: Readonly<Record<SaveState, string>> = {
  saved: 'Kaydedildi',
  dirty: 'Kaydedilmedi',
  saving: 'Kaydediliyor…',
  error: 'Kaydedilemedi',
  conflict: 'Başka pencerede değişti',
  invalid: 'Kaydedilemedi',
};

/** Kaydı bekleyen değişiklik var mı (sayfadan çıkarken uyarı için). */
export const hasUnsaved = (s: SaveState) => s === 'dirty' || s === 'saving' || s === 'error';

export function DocumentScreen({
  api,
  initial,
  onSaved,
  onOpenSettings,
}: {
  api: Api;
  initial: LoadedDocument;
  /** UYAP çıktısı kurulu değilse Ayarlar açılır. */
  onOpenSettings: () => void;
  /** Başlık veya içerik kaydedilince (yan listeyi tazelemek için). */
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(initial.baslik);
  const [state, setState] = useState<SaveState>('saved');
  const [format, setFormat] = useState(EMPTY_FORMAT);
  const [zoom, setZoom] = useState(1);
  const rev = useRef(initial.rev);
  const pending = useRef<{ baslik?: string; belge?: DocJson }>({});
  const timer = useRef<number | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const stateRef = useRef<SaveState>('saved');
  const setSave = (s: SaveState) => {
    stateRef.current = s;
    setState(s);
  };

  const flush = useCallback(async (): Promise<void> => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    if (inflight.current) await inflight.current;
    const change = pending.current;
    if (change.baslik === undefined && change.belge === undefined) return;
    if (stateRef.current === 'conflict') return;
    pending.current = {};
    setSave('saving');
    const run = api
      .saveDocument(initial.id, { rev: rev.current, ...change })
      .then((r) => {
        rev.current = r.rev;
        // Kayıt sürerken yeni değişiklik geldiyse durum "kaydedilmedi" kalır.
        const more = pending.current.baslik !== undefined || pending.current.belge !== undefined;
        setSave(more ? 'dirty' : 'saved');
        onSaved();
      })
      .catch((err: unknown) => {
        // Kaydedilemeyen değişiklik kaybolmasın: sonra gelenlerle birleştirilip yeniden denenir.
        pending.current = { ...change, ...pending.current };
        if (err instanceof ApiError && err.code === 'DOC_VERSION_CONFLICT') setSave('conflict');
        else if (err instanceof ApiError && err.code === 'DOC_SCHEMA_INVALID') setSave('invalid');
        else setSave('error');
      })
      .finally(() => {
        inflight.current = null;
      });
    inflight.current = run;
    await run;
  }, [api, initial.id, onSaved]);

  const schedule = useCallback(
    (change: { baslik?: string; belge?: DocJson }) => {
      pending.current = { ...pending.current, ...change };
      if (stateRef.current === 'conflict') return;
      setSave('dirty');
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), SAVE_DELAY_MS);
    },
    [flush],
  );

  const editor = useEditor({
    extensions: buildEditorExtensions({ headless: false }),
    content: initial.belge as JSONContent,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        lang: 'tr',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': 'Dilekçe metni',
        spellcheck: 'true',
        class: 'outline-none',
      },
      handleDrop: () => true, // dosya/öğe bırakma reddedilir (kapalı şema)
    },
    onUpdate: ({ editor: e }) => schedule({ belge: e.getJSON() as DocJson }),
    onSelectionUpdate: ({ editor: e }) => syncFormat(e),
    onTransaction: ({ editor: e }) => syncFormat(e),
  });

  const formatRef = useRef(EMPTY_FORMAT);
  function syncFormat(e: Editor) {
    const next = formatStateOf(e);
    if (!sameFormat(next, formatRef.current)) {
      formatRef.current = next;
      setFormat(next);
    }
  }

  // Ekrandan çıkarken (başka sohbete/dilekçeye geçiş) bekleyen değişiklik gönderilir.
  useEffect(
    () => () => {
      void flush();
    },
    [flush],
  );

  // Kaydedilmemiş değişiklikle pencere kapatılırken tarayıcı uyarır.
  useEffect(() => {
    const onBefore = (e: BeforeUnloadEvent) => {
      if (hasUnsaved(stateRef.current)) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, []);

  // Dar ekranda kâğıt sığacak kadar küçültülür (CSS zoom; metin yeniden akmaz, çıktı aynı kalır).
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = entry?.contentRect.width ?? PAPER_PX;
      setZoom(Math.min(1, Math.max(0.35, (w - 16) / PAPER_PX)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [udfBusy, setUdfBusy] = useState(false);
  const [udfError, setUdfError] = useState<{ message: string; setup: boolean } | null>(null);
  const downloadUdf = async () => {
    setUdfError(null);
    setUdfBusy(true);
    try {
      await flush();
      const { blob, fileName } = await api.downloadUdf(initial.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.append(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      const e = err instanceof ApiError ? err : null;
      setUdfError({
        message: e?.message ?? 'UYAP dosyası indirilemedi.',
        // Sunucu "hazır değil" (503) derse çözüm Ayarlar'dadır.
        setup: e?.status === 503,
      });
    } finally {
      setUdfBusy(false);
    }
  };

  const downloadWord = async () => {
    await flush();
    const a = document.createElement('a');
    a.href = wordUrl(initial.id);
    a.rel = 'noopener';
    document.body.append(a);
    a.click();
    a.remove();
  };

  // Gönder öncesi kontrol: indirmeden önce künye, alıntı, kalan işaret ve gizleme etiketi denetlenir.
  // Sorun yoksa indirme hemen sürer; varsa liste gösterilir, kullanıcı düzeltir ya da yine de indirir.
  type Format = 'word' | 'udf';
  const [checking, setChecking] = useState<Format | null>(null);
  const [check, setCheck] = useState<
    | { kind: 'issues'; format: Format; result: PrecheckResult }
    | { kind: 'clean'; result: PrecheckResult }
    | { kind: 'failed'; format: Format; message: string }
    | null
  >(null);
  const run = (format: Format) => (format === 'word' ? downloadWord() : downloadUdf());
  const exportWith = async (format: Format) => {
    setCheck(null);
    setChecking(format);
    try {
      await flush();
      const result = await api.checkDocument(initial.id);
      if (result.sorun > 0) {
        setCheck({ kind: 'issues', format, result });
        return;
      }
      setCheck({ kind: 'clean', result });
    } catch (err) {
      setCheck({
        kind: 'failed',
        format,
        message: err instanceof ApiError ? err.message : 'Uygulamaya ulaşılamadı.',
      });
      return;
    } finally {
      setChecking(null);
    }
    await run(format);
  };

  const layout = docLayoutOf(initial.belge.attrs ?? {});
  const paperVars = {
    '--eda-paper-font': FONT_CSS[layout.fontFamily],
    '--eda-paper-font-size': `${layout.fontSizePt}pt`,
    '--eda-paper-line-height': String(layout.lineHeight),
    '--eda-zoom': String(zoom),
  } as React.CSSProperties;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 md:px-4">
        <Input
          aria-label="Dilekçe adı"
          value={title}
          maxLength={200}
          onChange={(e) => {
            setTitle(e.target.value);
            schedule({ baslik: e.target.value });
          }}
          size="sm"
          className="min-w-0 flex-1 basis-56"
        />
        <output aria-live="polite" className="text-caption text-fg-subtle" data-save-state={state}>
          {SAVE_TEXT[state]}
        </output>
        <Button
          size="sm"
          variant="primary"
          leadingIcon="action.export"
          loading={checking === 'word'}
          loadingLabel="Kontrol ediliyor…"
          disabled={state === 'conflict' || checking !== null}
          onClick={() => void exportWith('word')}
        >
          Word indir
        </Button>
        <Button
          size="sm"
          variant="outline"
          leadingIcon="action.export"
          loading={udfBusy || checking === 'udf'}
          loadingLabel={checking === 'udf' ? 'Kontrol ediliyor…' : 'Hazırlanıyor…'}
          disabled={state === 'conflict' || checking !== null}
          onClick={() => void exportWith('udf')}
        >
          UYAP (UDF)
        </Button>
      </div>
      <div
        role="toolbar"
        aria-label="Biçimlendirme"
        className="flex flex-wrap items-center gap-0.5 border-b border-border px-3 py-1.5 md:px-4"
      >
        <FormatToolbar editor={editor} state={format} editable={state !== 'conflict'} />
      </div>
      {check && (
        <div className="px-3 pt-3 md:px-4">
          {check.kind === 'issues' ? (
            <PrecheckPanel
              result={check.result}
              format={check.format}
              onReveal={(text) => (editor ? revealText(editor, text) : false)}
              onDownload={() => {
                const f = check.format;
                setCheck(null);
                void run(f);
              }}
              onClose={() => setCheck(null)}
            />
          ) : check.kind === 'clean' ? (
            <PrecheckClean result={check.result} onClose={() => setCheck(null)} />
          ) : (
            <Alert
              tone="warning"
              title="Kontrol yapılamadı"
              actions={
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const f = check.format;
                      setCheck(null);
                      void run(f);
                    }}
                  >
                    Kontrolsüz indir
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setCheck(null)}>
                    Kapat
                  </Button>
                </>
              }
            >
              {check.message}
            </Alert>
          )}
        </div>
      )}
      {udfError && (
        <div className="px-3 pt-3 md:px-4">
          <Alert
            tone="warning"
            title="UYAP dosyası indirilemedi"
            actions={
              <>
                {udfError.setup && (
                  <Button size="sm" variant="outline" onClick={onOpenSettings}>
                    Ayarları aç
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => setUdfError(null)}>
                  Kapat
                </Button>
              </>
            }
          >
            {udfError.message}
          </Alert>
        </div>
      )}
      {state === 'conflict' && (
        <div className="px-3 pt-3 md:px-4">
          <Alert
            tone="warning"
            title="Bu dilekçe başka bir pencerede değiştirildi"
            actions={
              <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
                Güncel hâlini aç
              </Button>
            }
          >
            Üzerine yazmamak için buradaki son değişiklikler kaydedilmedi.
          </Alert>
        </div>
      )}
      {(state === 'error' || state === 'invalid') && (
        <div className="px-3 pt-3 md:px-4">
          <Alert
            tone="danger"
            title="Değişiklikler kaydedilemedi"
            actions={
              state === 'error' ? (
                <Button size="sm" variant="outline" onClick={() => void flush()}>
                  Yeniden dene
                </Button>
              ) : undefined
            }
          >
            {state === 'error'
              ? 'Uygulamaya ulaşılamadı. Değişiklikleriniz bu pencerede duruyor.'
              : 'Dilekçe izin verilen boyutu aşıyor. Bir kısmını ayrı bir dilekçeye taşıyın.'}
          </Alert>
        </div>
      )}
      <div ref={frame} className="min-h-0 flex-1 overflow-auto bg-surface-sunken px-2 py-6">
        <div className="eda-paper mx-auto" data-theme="light" style={paperVars}>
          <EditorContent editor={editor} />
        </div>
      </div>
    </div>
  );
}
