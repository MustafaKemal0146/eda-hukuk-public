'use client';
// İlk açılış: tek adım. Kullanıcı kendi Anthropic API anahtarını girer; anahtar yalnız bu bilgisayarda
// saklanır ve hiçbir yanıtta geri dönmez. Sunucu anahtarı Anthropic'e sorarak doğrular; internet yoksa
// yine kaydeder ve bunu söyler.
import { Alert, BrandMark, Button, Card, Field, Icon, PasswordInput } from '@eda/ui';
import { useId, useState } from 'react';
import type { Api } from '../../lib/api.ts';

export const KEY_FORMAT_HINT = 'Anahtar "sk-ant-" ile başlar.';

export function KeySetupForm({
  api,
  onSaved,
  submitLabel = 'Kaydet ve başla',
  autoFocus = false,
}: {
  api: Api;
  onSaved: (verified: boolean) => void;
  submitLabel?: string;
  autoFocus?: boolean;
}) {
  const id = useId();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const value = key.trim();
    if (value === '') {
      setError('API anahtarınızı yapıştırın.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.saveKey(value);
      if (!r.ok) {
        setError(
          r.neden === 'bicim'
            ? `Bu bir Anthropic API anahtarına benzemiyor. ${KEY_FORMAT_HINT}`
            : 'Anthropic bu anahtarı kabul etmedi. Anahtarı kontrol edip yeniden deneyin.',
        );
        return;
      }
      setKey('');
      onSaved(r.dogrulandi);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Anahtar kaydedilemedi.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field
        label="Anthropic API anahtarı"
        description={KEY_FORMAT_HINT}
        {...(error ? { error } : {})}
      >
        <PasswordInput
          id={id}
          name="anahtar"
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
          placeholder="sk-ant-..."
          value={key}
          onChange={(e) => setKey(e.target.value)}
          labels={{ show: 'Anahtarı göster', hide: 'Anahtarı gizle' }}
        />
      </Field>
      <Button type="submit" loading={busy} loadingLabel="Doğrulanıyor…">
        {submitLabel}
      </Button>
    </form>
  );
}

export function KeySetup({ api, onDone }: { api: Api; onDone: (verified: boolean) => void }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg px-4 py-10">
      <div className="flex w-full max-w-md flex-col gap-6">
        <div className="flex items-center gap-2.5">
          <BrandMark size="md" />
          <span className="font-display text-title font-semibold tracking-tight text-fg">
            E.D.A. Hukuk
          </span>
          <span className="rounded-sm border border-border px-1.5 text-caption text-fg-muted">
            Kişisel
          </span>
        </div>
        <Card className="flex flex-col gap-5 p-6">
          <div className="flex flex-col gap-1.5">
            <h1 className="font-display text-heading-md text-fg">Hoş geldiniz</h1>
            <p className="text-body-sm text-fg-muted">
              Başlamak için tek bir şey gerekiyor: kendi Anthropic API anahtarınız. Hesap açmanız,
              sunucu kurmanız gerekmez.
            </p>
          </div>
          <KeySetupForm api={api} onSaved={onDone} autoFocus />
          <ul className="flex flex-col gap-2 border-t border-border pt-4 text-caption text-fg-muted">
            <li className="flex items-start gap-2">
              <Icon icon="status.secure" size="sm" className="mt-0.5 shrink-0 text-success" />
              Anahtar yalnız bu bilgisayarda saklanır; ekranda bir daha gösterilmez.
            </li>
            <li className="flex items-start gap-2">
              <Icon icon="data-class.client" size="sm" className="mt-0.5 shrink-0 text-success" />
              Kişisel veriler yapay zekâya gönderilmeden önce maskelenir.
            </li>
            <li className="flex items-start gap-2">
              <Icon icon="notice.info" size="sm" className="mt-0.5 shrink-0 text-fg-subtle" />
              Anahtarı Anthropic Console'da &quot;API Keys&quot; bölümünden oluşturabilirsiniz.
            </li>
          </ul>
        </Card>
        <Alert tone="info">
          E.D.A. Hukuk mesleki araştırma ve taslak aracıdır; nihai hukuki tavsiye yerine geçmez.
        </Alert>
      </div>
    </main>
  );
}
