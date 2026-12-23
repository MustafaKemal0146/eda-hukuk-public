'use client';
// Ayarlar: API anahtarı (yalnız son dört hane görünür; değiştir veya kaldır), görünüm ve verilerin
// durduğu klasör. Kurumsal ayarların (büro, üyelik, faturalama, MFA) kişisel uygulamada karşılığı yok.
import { Alert, Button, Dialog, SegmentedControl } from '@eda/ui';
import { useState } from 'react';
import type { Api, Durum } from '../../lib/api.ts';
import type { Theme } from '../../lib/prefs.ts';
import { KeySetupForm } from '../setup/key-setup.tsx';

export function SettingsDialog({
  open,
  onOpenChange,
  api,
  durum,
  theme,
  onThemeChange,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  api: Api;
  durum: Durum;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  onChanged: () => void;
}) {
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const key = durum.anahtar;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setChanging(false);
          setNote(null);
          setRemoveError(null);
        }
        onOpenChange(o);
      }}
      title="Ayarlar"
      size="md"
      labels={{ close: 'Kapat' }}
    >
      <div className="flex flex-col gap-6">
        <section aria-labelledby="ayar-anahtar" className="flex flex-col gap-3">
          <h3 id="ayar-anahtar" className="text-body font-semibold text-fg">
            Anthropic API anahtarı
          </h3>
          {key.configured && !changing ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="rounded-sm border border-border bg-surface-sunken px-2 py-1 font-mono text-code text-fg">
                sk-ant-…{key.last4}
              </span>
              <div className="ml-auto flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setChanging(true)}>
                  Değiştir
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setRemoveError(null);
                    api
                      .removeKey()
                      .then(onChanged)
                      .catch(() => setRemoveError('Anahtar kaldırılamadı. Yeniden deneyin.'));
                  }}
                >
                  Kaldır
                </Button>
              </div>
            </div>
          ) : (
            <KeySetupForm
              api={api}
              submitLabel="Anahtarı kaydet"
              autoFocus
              onSaved={(verified) => {
                setChanging(false);
                setNote(
                  verified
                    ? 'Anahtar doğrulandı ve kaydedildi.'
                    : 'Anahtar kaydedildi; internet olmadığı için doğrulanamadı.',
                );
                onChanged();
              }}
            />
          )}
          {note && <Alert tone="success">{note}</Alert>}
          {removeError && <Alert tone="danger">{removeError}</Alert>}
        </section>

        <section aria-labelledby="ayar-gorunum" className="flex flex-col gap-3">
          <h3 id="ayar-gorunum" className="text-body font-semibold text-fg">
            Görünüm
          </h3>
          <SegmentedControl
            label="Tema"
            value={theme}
            onValueChange={onThemeChange}
            options={[
              { value: 'system', label: 'Sistem', icon: 'theme.system' },
              { value: 'light', label: 'Açık', icon: 'theme.light' },
              { value: 'dark', label: 'Koyu', icon: 'theme.dark' },
            ]}
          />
        </section>

        <section aria-labelledby="ayar-veri" className="flex flex-col gap-2">
          <h3 id="ayar-veri" className="text-body font-semibold text-fg">
            Verileriniz
          </h3>
          <p className="text-body-sm text-fg-muted">
            Sohbetler ve ayarlar yalnız bu bilgisayarda, şu klasörde saklanır:
          </p>
          <code className="block overflow-x-auto rounded-sm border border-border bg-surface-sunken px-2 py-1.5 font-mono text-code text-fg">
            {durum.veriKlasoru}
          </code>
          <p className="text-caption text-fg-subtle">Sürüm {durum.surum}</p>
        </section>
      </div>
    </Dialog>
  );
}
