'use client';
// Dava klasörü: taraflar (yapay zekâya giden metinde adları gizlenir; başka dosyada karşı yanda ise
// çıkar çatışması uyarısı), elle girilen süre ve duruşma tarihleri, dosyadaki sohbet ve dilekçeler,
// notlar. Uygulama süre hesaplamaz: tarihi avukat girer.
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Field,
  IconButton,
  Input,
  Loader,
  Select,
  Textarea,
} from '@eda/ui';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import {
  type Api,
  ApiError,
  type CaseConflict,
  type CaseDateItem,
  type DateKind,
  type LoadedCase,
  type PartyKind,
  type PartySide,
} from '../../lib/api.ts';
import { isoToTr } from '../../lib/sources.ts';

export const SIDE_LABEL: Record<PartySide, string> = {
  muvekkil: 'Müvekkil',
  karsi: 'Karşı taraf',
  diger: 'Diğer (tanık, bilirkişi…)',
};
const KIND_LABEL: Record<PartyKind, string> = { kisi: 'Kişi', kurum: 'Kurum / şirket' };
export const DATE_KIND_LABEL: Record<DateKind, string> = { sure: 'Süre', durusma: 'Duruşma' };

/** Tarih durumu: tamamlanmamış ve geçmiş → gecikti; 7 gün içinde → yaklaşıyor. */
export function dateState(
  d: Pick<CaseDateItem, 'date' | 'done'>,
  today: string,
): 'tamam' | 'gecikti' | 'yaklasiyor' | 'ileri' {
  if (d.done) return 'tamam';
  if (d.date < today) return 'gecikti';
  const days = (Date.parse(`${d.date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  return days <= 7 ? 'yaklasiyor' : 'ileri';
}

function istanbulToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function CaseScreen({
  api,
  caseId,
  onChanged,
  onDeleted,
  onOpenConversation,
  onOpenDocument,
  onStartChat,
  onNewDocument,
}: {
  api: Api;
  caseId: string;
  onChanged: () => void;
  onDeleted: () => void;
  onOpenConversation: (id: string) => void;
  onOpenDocument: (id: string) => void;
  onStartChat: (caseId: string) => Promise<void>;
  onNewDocument: (caseId: string, title: string) => Promise<void>;
}) {
  const [data, setData] = useState<LoadedCase | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<CaseConflict[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const today = istanbulToday();

  const reload = useCallback(() => {
    api
      .loadCase(caseId)
      .then((d) => {
        setData(d);
        setMissing(false);
      })
      .catch(() => setMissing(true));
  }, [api, caseId]);

  useEffect(() => {
    setData(null);
    setConflicts([]);
    reload();
  }, [reload]);

  const fail = (e: unknown) =>
    setError(e instanceof ApiError && e.message ? e.message : 'Kaydedilemedi. Yeniden deneyin.');

  const save = (input: Parameters<Api['saveCase']>[1]) => {
    setError(null);
    void api
      .saveCase(caseId, input)
      .then((d) => {
        setData(d);
        onChanged();
      })
      .catch(fail);
  };

  if (missing) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <Alert tone="warning" title="Dosya bulunamadı">
          Bu dava klasörü silinmiş olabilir.
        </Alert>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Loader label="Dosya yükleniyor" />
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-6 px-4 py-5 sm:px-6">
        <header className="flex flex-col gap-3">
          <Input
            aria-label="Dosya adı"
            defaultValue={data.baslik}
            key={`b-${data.baslik}`}
            className="font-display text-title-lg font-semibold"
            onBlur={(e) =>
              e.target.value.trim() !== data.baslik && save({ baslik: e.target.value })
            }
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Mahkeme">
              <Input
                defaultValue={data.mahkeme ?? ''}
                key={`m-${data.mahkeme}`}
                placeholder="ör. Ankara 5. Sulh Hukuk Mahkemesi"
                onBlur={(e) =>
                  e.target.value.trim() !== (data.mahkeme ?? '') &&
                  save({ mahkeme: e.target.value })
                }
              />
            </Field>
            <Field label="Esas no">
              <Input
                defaultValue={data.esasNo ?? ''}
                key={`e-${data.esasNo}`}
                placeholder="ör. 2026/123"
                onBlur={(e) =>
                  e.target.value.trim() !== (data.esasNo ?? '') && save({ esasNo: e.target.value })
                }
              />
            </Field>
          </div>
          {error && <Alert tone="danger">{error}</Alert>}
        </header>

        <section aria-labelledby="taraflar" className="flex flex-col gap-3">
          <div>
            <h2 id="taraflar" className="text-title font-semibold text-fg">
              Taraflar
            </h2>
            <p className="text-caption text-fg-muted">
              Buraya yazdığınız adlar ve kimlik numaraları yapay zekâya giden metinde gizlenir (tüm
              sohbetlerde). Başka dosyada karşı yanda olan kişi için uyarı çıkar.
            </p>
          </div>
          {conflicts.length > 0 && (
            <Alert tone="danger" title="Olası çıkar çatışması">
              {conflicts.map((c) => (
                <span key={`${c.caseId}-${c.name}`} className="block">
                  {c.name}, “{c.caseTitle}” dosyasında{' '}
                  {SIDE_LABEL[c.side].toLocaleLowerCase('tr-TR')} olarak kayıtlı.
                </span>
              ))}
              <span className="mt-1 block">
                Avukatlık Kanunu ve meslek kuralları bakımından kontrol edin.
              </span>
            </Alert>
          )}
          {data.taraflar.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {data.taraflar.map((p) => (
                <li
                  key={p.id}
                  className="flex items-center gap-2 rounded-md border border-border px-3 py-2"
                >
                  <Badge
                    tone={
                      p.side === 'muvekkil' ? 'success' : p.side === 'karsi' ? 'warning' : 'neutral'
                    }
                    size="sm"
                  >
                    {SIDE_LABEL[p.side].split(' (')[0]}
                  </Badge>
                  <span className="min-w-0 flex-1 truncate text-body-sm text-fg">{p.name}</span>
                  <span className="text-caption text-fg-subtle">
                    {KIND_LABEL[p.kind]}
                    {p.tckn ? ' · TC kimlik kayıtlı' : p.vkn ? ' · vergi no kayıtlı' : ''}
                  </span>
                  <IconButton
                    icon="action.delete"
                    label={`Tarafı sil: ${p.name}`}
                    size="sm"
                    onClick={() =>
                      void api.removeParty(caseId, p.id).then(() => {
                        setConflicts([]);
                        reload();
                      })
                    }
                  />
                </li>
              ))}
            </ul>
          )}
          <PartyForm
            onAdd={async (input) => {
              setError(null);
              try {
                const r = await api.addParty(caseId, input);
                setConflicts(r.catismalar);
                reload();
                return true;
              } catch (e) {
                fail(e);
                return false;
              }
            }}
          />
        </section>

        <section aria-labelledby="tarihler" className="flex flex-col gap-3">
          <div>
            <h2 id="tarihler" className="text-title font-semibold text-fg">
              Süreler ve duruşmalar
            </h2>
            <p className="text-caption text-fg-muted">
              Tarihleri siz girersiniz; uygulama süre hesaplamaz.
            </p>
          </div>
          {data.tarihler.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {data.tarihler.map((d) => {
                const st = dateState(d, today);
                return (
                  <li
                    key={d.id}
                    data-durum={st}
                    className={
                      st === 'gecikti'
                        ? 'flex items-center gap-2 rounded-md border border-danger bg-danger-soft px-3 py-2'
                        : st === 'yaklasiyor'
                          ? 'flex items-center gap-2 rounded-md border border-warning bg-warning-soft px-3 py-2'
                          : 'flex items-center gap-2 rounded-md border border-border px-3 py-2'
                    }
                  >
                    <Checkbox
                      checked={d.done}
                      label={<span className="sr-only">Tamamlandı: {d.title}</span>}
                      onCheckedChange={(v) =>
                        void api.setCaseDateDone(caseId, d.id, v).then(reload)
                      }
                    />
                    <span className="w-24 shrink-0 text-body-sm font-medium text-fg">
                      {isoToTr(d.date)}
                    </span>
                    <Badge tone="neutral" size="sm">
                      {DATE_KIND_LABEL[d.kind]}
                    </Badge>
                    <span
                      className={
                        d.done
                          ? 'min-w-0 flex-1 truncate text-body-sm text-fg-subtle line-through'
                          : 'min-w-0 flex-1 truncate text-body-sm text-fg'
                      }
                    >
                      {d.title}
                    </span>
                    {st === 'gecikti' && (
                      <span className="text-caption font-medium text-danger">Tarihi geçti</span>
                    )}
                    {st === 'yaklasiyor' && (
                      <span className="text-caption font-medium text-warning">7 gün içinde</span>
                    )}
                    <IconButton
                      icon="action.delete"
                      label={`Tarihi sil: ${d.title}`}
                      size="sm"
                      onClick={() => void api.removeCaseDate(caseId, d.id).then(reload)}
                    />
                  </li>
                );
              })}
            </ul>
          )}
          <DateForm
            onAdd={async (input) => {
              setError(null);
              try {
                await api.addCaseDate(caseId, input);
                reload();
                onChanged();
                return true;
              } catch (e) {
                fail(e);
                return false;
              }
            }}
          />
        </section>

        <section aria-labelledby="isler" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="isler" className="flex-1 text-title font-semibold text-fg">
              Bu dosyadaki sohbet ve dilekçeler
            </h2>
            <Button
              size="sm"
              variant="outline"
              leadingIcon="nav.new-chat"
              onClick={() => void onStartChat(caseId)}
            >
              Bu dosyada sohbet başlat
            </Button>
            <Button
              size="sm"
              variant="outline"
              leadingIcon="nav.documents"
              onClick={() => void onNewDocument(caseId, data.baslik)}
            >
              Bu dosyada dilekçe aç
            </Button>
          </div>
          {data.sohbetler.length === 0 && data.dilekceler.length === 0 ? (
            <p className="text-caption text-fg-subtle">
              Henüz bu dosyaya bağlı sohbet veya dilekçe yok.
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {data.sohbetler.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => onOpenConversation(c.id)}
                    className="text-body-sm text-fg underline-offset-2 hover:underline focus-visible:focus-ring"
                  >
                    Sohbet: {c.title ?? 'Yeni sohbet'}
                  </button>
                </li>
              ))}
              {data.dilekceler.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    onClick={() => onOpenDocument(d.id)}
                    className="text-body-sm text-fg underline-offset-2 hover:underline focus-visible:focus-ring"
                  >
                    Dilekçe: {d.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="notlar" className="flex flex-col gap-2">
          <h2 id="notlar" className="text-title font-semibold text-fg">
            Notlar
          </h2>
          <Textarea
            aria-labelledby="notlar"
            defaultValue={data.notlar}
            rows={4}
            placeholder="Dosyayla ilgili kendi notlarınız (yalnız bu bilgisayarda)."
            onBlur={(e) => e.target.value !== data.notlar && save({ notlar: e.target.value })}
          />
        </section>

        <footer className="border-t border-border pt-4">
          {confirmDelete ? (
            <Alert
              tone="danger"
              title="Dosya silinsin mi?"
              actions={
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => void api.deleteCase(caseId).then(onDeleted)}
                  >
                    Sil
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                    Vazgeç
                  </Button>
                </div>
              }
            >
              Taraflar, tarihler ve notlar silinir. Bağlı sohbet ve dilekçeler kalır.
            </Alert>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              leadingIcon="action.delete"
              onClick={() => setConfirmDelete(true)}
            >
              Dosyayı sil
            </Button>
          )}
        </footer>
      </div>
    </div>
  );
}

function PartyForm({
  onAdd,
}: {
  onAdd: (input: {
    rol: PartySide;
    tur: PartyKind;
    ad: string;
    tckn?: string;
    vkn?: string;
  }) => Promise<boolean>;
}) {
  const [ad, setAd] = useState('');
  const [rol, setRol] = useState<PartySide>('muvekkil');
  const [tur, setTur] = useState<PartyKind>('kisi');
  const [no, setNo] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (ad.trim() === '') return;
    setBusy(true);
    const digits = no.replace(/\D/g, '');
    const ok = await onAdd({
      rol,
      tur,
      ad,
      ...(digits === '' ? {} : tur === 'kisi' ? { tckn: digits } : { vkn: digits }),
    });
    setBusy(false);
    if (ok) {
      setAd('');
      setNo('');
    }
  };
  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="grid gap-2 rounded-md border border-dashed border-border p-3 sm:grid-cols-[1fr_auto_auto_10rem_auto]"
    >
      <Input
        aria-label="Taraf adı"
        placeholder="Ad soyad veya unvan"
        value={ad}
        onChange={(e) => setAd(e.target.value)}
      />
      <Select
        aria-label="Taraf rolü"
        value={rol}
        onChange={(e) => setRol(e.target.value as PartySide)}
        options={(Object.keys(SIDE_LABEL) as PartySide[]).map((v) => ({
          value: v,
          label: SIDE_LABEL[v].split(' (')[0] ?? v,
        }))}
      />
      <Select
        aria-label="Taraf türü"
        value={tur}
        onChange={(e) => setTur(e.target.value as PartyKind)}
        options={(Object.keys(KIND_LABEL) as PartyKind[]).map((v) => ({
          value: v,
          label: KIND_LABEL[v],
        }))}
      />
      <Input
        aria-label={tur === 'kisi' ? 'TC kimlik no (isteğe bağlı)' : 'Vergi no (isteğe bağlı)'}
        placeholder={tur === 'kisi' ? 'TC kimlik (isteğe bağlı)' : 'Vergi no (isteğe bağlı)'}
        inputMode="numeric"
        value={no}
        onChange={(e) => setNo(e.target.value)}
      />
      <Button type="submit" size="md" loading={busy} disabled={ad.trim() === ''}>
        Taraf ekle
      </Button>
    </form>
  );
}

function DateForm({
  onAdd,
}: {
  onAdd: (input: { baslik: string; tarih: string; tur: DateKind }) => Promise<boolean>;
}) {
  const [baslik, setBaslik] = useState('');
  const [tarih, setTarih] = useState('');
  const [tur, setTur] = useState<DateKind>('sure');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (baslik.trim() === '' || tarih === '') return;
    setBusy(true);
    const ok = await onAdd({ baslik, tarih, tur });
    setBusy(false);
    if (ok) {
      setBaslik('');
      setTarih('');
    }
  };
  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="grid gap-2 rounded-md border border-dashed border-border p-3 sm:grid-cols-[10rem_auto_1fr_auto]"
    >
      <Input
        aria-label="Tarih"
        type="date"
        value={tarih}
        onChange={(e) => setTarih(e.target.value)}
      />
      <Select
        aria-label="Tarih türü"
        value={tur}
        onChange={(e) => setTur(e.target.value as DateKind)}
        options={(Object.keys(DATE_KIND_LABEL) as DateKind[]).map((v) => ({
          value: v,
          label: DATE_KIND_LABEL[v],
        }))}
      />
      <Input
        aria-label="Açıklama"
        placeholder="ör. Cevap dilekçesi son gün"
        value={baslik}
        onChange={(e) => setBaslik(e.target.value)}
      />
      <Button type="submit" loading={busy} disabled={baslik.trim() === '' || tarih === ''}>
        Tarih ekle
      </Button>
    </form>
  );
}
