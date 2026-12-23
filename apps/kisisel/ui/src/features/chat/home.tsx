'use client';
// Yeni sohbet: günün saatine göre karşılama, istem kutusu ve dört hızlı başlangıç. İlk mesaj
// gönderilince sohbet oluşturulur ve sohbet ekranı mesajı bir kez gönderir.
import { Alert, Icon, IconTile } from '@eda/ui';
import type { IconName } from '@eda/ui/icons';
import type { FileUIPart } from 'ai';
import { useEffect, useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { greetingFor } from '../../lib/greeting.ts';
import { useAttachments } from './attachments.ts';
import { Composer, type ComposerMode } from './composer.tsx';

const STARTERS: readonly { icon: IconName; title: string; body: string; attach?: true }[] = [
  {
    icon: 'nav.legislation',
    title: 'Kanun incele',
    body: 'Beş yılı aşan kira sözleşmesinde kira bedelinin belirlenmesi',
  },
  {
    icon: 'nav.decisions',
    title: 'Emsal karar bul',
    body: 'Kat karşılığı inşaat sözleşmesinde gecikme cezası ve nama ifa izni',
  },
  {
    icon: 'nav.documents',
    title: 'Dilekçe taslağı',
    body: 'Haksız feshedilen işçi için kıdem tazminatı dava dilekçesi taslağı',
  },
  {
    icon: 'nav.kunye-check',
    title: 'Sözleşme analizi',
    body: 'Ekteki sözleşmedeki rekabet yasağı ve cezai şart hükümlerini incele',
    // Belgeyi seçtirir: metin hazırlanır ve dosya seçici açılır.
    attach: true,
  },
];

const PILLARS: readonly { icon: IconName; title: string; body: string }[] = [
  {
    icon: 'citation.verified',
    title: 'Kaynağıyla yanıt',
    body: 'Künyeler kayıttan gelir ve resmî kaynakta doğrulanır.',
  },
  {
    icon: 'status.secure',
    title: 'Veriniz bilgisayarınızda',
    body: 'Sohbetler yalnız bu bilgisayarda saklanır; hesap ve bulut yok.',
  },
  {
    icon: 'data-class.client',
    title: 'Kişisel veri maskelenir',
    body: 'Ad, T.C. kimlik no gibi veriler yapay zekâya gitmeden maskelenir.',
  },
];

export function Home({
  api,
  onStart,
  mode,
  onModeChange,
}: {
  api: Api;
  onStart: (text: string, files: FileUIPart[]) => Promise<void>;
  mode: ComposerMode;
  onModeChange: (mode: ComposerMode) => void;
}) {
  const attachments = useAttachments(api);
  const [greeting, setGreeting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seed, setSeed] = useState<{ text: string; n: number; attach: boolean }>({
    text: '',
    n: 0,
    attach: false,
  });

  // Saat sunucuda (derlemede) bilinmez: karşılama istemcide hesaplanır.
  useEffect(() => setGreeting(greetingFor(new Date())), []);

  const start = async (text: string, files: FileUIPart[]) => {
    setError(null);
    try {
      await onStart(text, files);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sohbet başlatılamadı. Yeniden deneyin.');
    }
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col justify-center gap-8 px-4 py-10 md:px-6">
        <div className="flex flex-col gap-2 text-center">
          <p className="text-overline text-fg-subtle uppercase">Yeni sohbet</p>
          <h1 className="font-display text-heading-lg text-fg">
            {greeting
              ? `${greeting}. Bugün ne üzerinde çalışıyoruz?`
              : 'Bugün ne üzerinde çalışıyoruz?'}
          </h1>
          <p className="mx-auto max-w-xl text-body text-fg-muted">
            Mevzuat ve içtihat araştırması yapın, belgenizi veya fotoğrafını yükleyip sorun.
            Kaynaklar her yanıtın yanında künyesiyle gösterilir.
          </p>
        </div>

        <Composer
          key={seed.n}
          initialText={seed.text}
          onSubmit={start}
          mode={mode}
          onModeChange={onModeChange}
          attachments={attachments}
          openPickerSignal={seed.attach ? seed.n : 0}
          autoFocus
        />
        {error && (
          <Alert tone="danger" title="Sohbet başlatılamadı">
            {error}
          </Alert>
        )}

        <section aria-labelledby="hizli-baslangic" className="flex flex-col gap-3">
          <h2 id="hizli-baslangic" className="text-caption text-fg-subtle">
            Hızlı başlangıçlar
          </h2>
          <ul className="grid gap-2 sm:grid-cols-2">
            {STARTERS.map((s) => (
              <li key={s.title}>
                <button
                  type="button"
                  onClick={() => {
                    setSeed((p) => ({ text: s.body, n: p.n + 1, attach: s.attach === true }));
                  }}
                  className="group flex h-full w-full items-start gap-3 rounded-lg border border-border bg-surface p-3 text-left transition-colors duration-fast hover:border-border-strong hover:bg-surface-sunken focus-visible:focus-ring"
                >
                  <IconTile icon={s.icon} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-body-sm font-medium text-fg">{s.title}</span>
                    <span className="text-caption text-fg-muted">{s.body}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <ul className="grid gap-4 border-t border-border pt-6 sm:grid-cols-3">
          {PILLARS.map((p) => (
            <li key={p.title} className="flex items-start gap-2.5">
              <Icon icon={p.icon} size="sm" className="mt-0.5 shrink-0 text-primary" />
              <span className="flex flex-col gap-0.5">
                <span className="text-body-sm font-medium text-fg">{p.title}</span>
                <span className="text-caption text-fg-muted">{p.body}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
