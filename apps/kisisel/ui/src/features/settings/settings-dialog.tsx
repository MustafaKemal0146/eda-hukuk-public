'use client';
// Ayarlar: API anahtarı (yalnız son dört hane görünür; değiştir veya kaldır), görünüm ve verilerin
// durduğu klasör. Kurumsal ayarların (büro, üyelik, faturalama, MFA) kişisel uygulamada karşılığı yok.
import { Alert, Button, Dialog, Icon, IconButton, Loader, SegmentedControl } from '@eda/ui';
import { useEffect, useRef, useState } from 'react';
import {
  type Api,
  ApiError,
  BACKUP_URL,
  type Durum,
  type McpInfo,
  type UdfStatus,
} from '../../lib/api.ts';
import { claudeCodeHttp, claudeCodeStdio, desktopConfig } from '../../lib/mcp-config.ts';
import type { Theme } from '../../lib/prefs.ts';
import { KeySetupForm } from '../setup/key-setup.tsx';

function CopyBlock({
  label,
  value,
  secret = false,
}: {
  label: string;
  value: string;
  secret?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [shown, setShown] = useState(!secret);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <span className="flex-1 text-caption font-medium text-fg-muted">{label}</span>
        {secret && (
          <IconButton
            size="sm"
            icon={shown ? 'control.hide-password' : 'control.show-password'}
            label={shown ? 'Gizle' : 'Göster'}
            onClick={() => setShown((v) => !v)}
          />
        )}
        <IconButton
          size="sm"
          icon={copied ? 'control.check' : 'action.copy'}
          label={copied ? 'Kopyalandı' : `Kopyala: ${label}`}
          onClick={() => {
            void navigator.clipboard.writeText(value).then(
              () => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1600);
              },
              () => setCopied(false),
            );
          }}
        />
      </div>
      <pre className="max-h-40 overflow-auto rounded-sm border border-border bg-surface-sunken px-2 py-1.5 font-mono text-code whitespace-pre-wrap break-all text-fg">
        {shown ? value : value.replace(/Bearer [A-Za-z0-9_-]+/, 'Bearer ••••••••')}
      </pre>
    </div>
  );
}

function McpSection({ api, open }: { api: Api; open: boolean }) {
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!open) return;
    api
      .mcpInfo()
      .then(setInfo)
      .catch(() => setError(true));
  }, [api, open]);
  return (
    <section aria-labelledby="ayar-mcp" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 id="ayar-mcp" className="text-body font-semibold text-fg">
          Yapay zekâ araçlarından bağlan (MCP)
        </h3>
        <p className="text-body-sm text-fg-muted">
          Claude Desktop, Claude Code ve MCP destekleyen diğer araçlar E.D.A Hukuk'a bağlanıp soru
          sorabilir, karar ve mevzuat arayabilir, künye doğrulayabilir. Yanıtlar sizin API
          anahtarınızla ve aynı kişisel veri maskelemesiyle üretilir.
        </p>
      </div>
      {error && <Alert tone="danger">Bağlantı bilgisi alınamadı.</Alert>}
      {info && (
        <>
          <CopyBlock
            label="Claude Desktop (claude_desktop_config.json)"
            value={desktopConfig(info)}
          />
          <CopyBlock label="Claude Code (komut satırı)" value={claudeCodeStdio(info)} />
          <CopyBlock label="Uygulama açıkken HTTP ile" value={claudeCodeHttp(info)} secret />
          <div className="flex flex-wrap items-center gap-2">
            <p className="flex-1 text-caption text-fg-subtle">
              HTTP anahtarını yenilerseniz eski anahtarla kurulan bağlantılar çalışmaz.
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                api
                  .rotateMcp()
                  .then(setInfo)
                  .catch(() => setError(true));
              }}
            >
              Anahtarı yenile
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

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
      size="lg"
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

        <McpSection api={api} open={open} />

        <UdfSection api={api} open={open} />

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
            Sohbetler, dilekçeler ve ayarlar yalnız bu bilgisayarda, şu klasörde saklanır:
          </p>
          <code className="block overflow-x-auto rounded-sm border border-border bg-surface-sunken px-2 py-1.5 font-mono text-code text-fg">
            {durum.veriKlasoru}
          </code>
          <BackupControls api={api} />
          <p className="text-caption text-fg-subtle">Sürüm {durum.surum}</p>
        </section>
      </div>
    </Dialog>
  );
}

/** Tek tık yedek: indir; yedekten geri yükle (onaydan sonra sayfa yenilenir). */
function BackupControls({ api }: { api: Api }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const download = () => {
    const a = document.createElement('a');
    a.href = BACKUP_URL;
    a.rel = 'noopener';
    document.body.append(a);
    a.click();
    a.remove();
  };

  return (
    <div className="flex flex-col gap-2">
      <p className="text-body-sm text-fg-muted">
        Yedek tek bir dosyadır; sohbetleri, ekleri ve dilekçeleri içerir. API anahtarınız yedeğe
        girmez.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" leadingIcon="action.export" onClick={download}>
          Yedek indir
        </Button>
        <Button
          size="sm"
          variant="ghost"
          leadingIcon="control.upload"
          onClick={() => input.current?.click()}
        >
          Yedekten geri yükle
        </Button>
        <input
          ref={input}
          type="file"
          accept=".db,application/vnd.sqlite3"
          aria-label="Yedek dosyası"
          className="hidden"
          onChange={(e) => {
            setError(null);
            setFile(e.target.files?.[0] ?? null);
            e.target.value = '';
          }}
        />
      </div>
      {error && (
        <Alert tone="danger" title="Geri yüklenemedi">
          {error}
        </Alert>
      )}
      {file !== null && (
        // Ayarlar penceresi zaten bir modal; tasarım sistemi modal içinde modal açmaz (052 §14.2),
        // onay bu yüzden pencerenin içinde sorulur.
        <Alert
          tone="warning"
          title="Yedek geri yüklensin mi?"
          actions={
            <>
              <Button
                size="sm"
                variant="danger"
                loading={busy}
                loadingLabel="Geri yükleniyor…"
                onClick={() => {
                  setBusy(true);
                  api
                    .restoreBackup(file)
                    .then(() => window.location.assign('/'))
                    .catch((err: unknown) => {
                      setError(
                        err instanceof ApiError ? err.message : 'Beklenmeyen bir sorun oluştu.',
                      );
                      setBusy(false);
                      setFile(null);
                    });
                }}
              >
                Geri yükle
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setFile(null)}>
                Vazgeç
              </Button>
            </>
          }
        >
          Bu bilgisayardaki sohbetler ve dilekçeler “{file.name}” içindekilerle değiştirilir. Şu
          anki hâlinin bir kopyası veri klasöründe geri-yukleme-oncesi.db olarak kalır.
        </Alert>
      )}
    </div>
  );
}

/** UYAP (UDF) çıktısı: Python isteğe bağlı; durum, Python indirme adresi ve tek tık etkinleştirme. */
function UdfSection({ api, open }: { api: Api; open: boolean }) {
  const [st, setSt] = useState<UdfStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const refresh = () => {
    setFailed(false);
    api
      .udfStatus()
      .then(setSt)
      .catch(() => setFailed(true));
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: pencere her açıldığında durum yeniden okunur.
  useEffect(() => {
    if (open) refresh();
  }, [open]);

  const enable = () => {
    setBusy(true);
    api
      .setupUdf()
      .then(setSt)
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };

  return (
    <section aria-labelledby="ayar-udf" className="flex flex-col gap-2">
      <h3 id="ayar-udf" className="text-body font-semibold text-fg">
        UYAP (UDF) çıktısı
      </h3>
      <p className="text-body-sm text-fg-muted">
        Dilekçeleri UYAP Doküman Editörü’nün açtığı .udf biçiminde indirmek içindir. Word çıktısı
        bunsuz da çalışır.
      </p>
      {failed && <Alert tone="danger">Durum okunamadı. Uygulamayı yeniden başlatın.</Alert>}
      {st === null && !failed && <Loader label="Denetleniyor" />}
      {st?.durum === 'hazir' && (
        <p className="flex items-center gap-2 text-body-sm text-fg">
          <Icon icon="status.verified" size="sm" className="text-success" />
          Etkin (Python {st.surum})
        </p>
      )}
      {st?.durum === 'kuruluyor' && <Loader label="Kuruluyor" />}
      {st?.durum === 'kurulum_gerekli' && (
        <div className="flex flex-col gap-2">
          <p className="text-body-sm text-fg-muted">
            Bu bilgisayarda Python {st.surum} bulundu. Etkinleştirince gereken bileşen bir kez
            internetten indirilir (birkaç MB, yalnız bu uygulamanın klasörüne kurulur).
          </p>
          <div>
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              loadingLabel="Kuruluyor…"
              onClick={enable}
            >
              UYAP çıktısını etkinleştir
            </Button>
          </div>
        </div>
      )}
      {st?.durum === 'python_yok' && (
        <div className="flex flex-col gap-2">
          <p className="text-body-sm text-fg-muted">
            UYAP çıktısı için Python {st.gerekenPython} gerekiyor
            {st.bulunan ? ` (bu bilgisayarda Python ${st.bulunan} var)` : ''}. Python’u resmî
            sitesinden kurduktan sonra “Yeniden denetle”ye basın.
          </p>
          <div className="flex flex-wrap gap-2">
            <a
              href={st.indirmeAdresi}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-control-sm items-center gap-1.5 rounded-md border border-border px-3 text-body-sm font-medium text-fg hover:bg-surface-sunken focus-visible:focus-ring"
            >
              Python’u indir (python.org)
              <Icon icon="action.external" size="sm" />
            </a>
            <Button size="sm" variant="ghost" onClick={refresh}>
              Yeniden denetle
            </Button>
          </div>
        </div>
      )}
      {st?.durum === 'hata' && (
        <Alert
          tone="danger"
          title="UYAP çıktısı kurulamadı"
          actions={
            <Button size="sm" variant="outline" loading={busy} onClick={enable}>
              Yeniden dene
            </Button>
          }
        >
          {st.mesaj}
        </Alert>
      )}
    </section>
  );
}
