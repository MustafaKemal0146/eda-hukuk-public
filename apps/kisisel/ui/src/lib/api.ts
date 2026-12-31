// Kişisel sunucunun yerel API'si (apps/kisisel/src/app.ts). Aynı kökenden çağrılır; tarayıcı POST,
// PUT ve DELETE isteklerinde Origin başlığını kendisi ekler (sunucu Origin denetimi bunu ister).
import type { EdaUIMessage } from './chat-types.ts';

export type KeyStatus = { configured: false } | { configured: true; last4: string };

export type Durum = {
  surum: string;
  anahtar: KeyStatus;
  /** Verilerin durduğu klasör (yalnız bilgi). */
  veriKlasoru: string;
};

export type ConversationListItem = {
  id: string;
  title: string | null;
  createdAt: string;
};

export type LoadedConversation = {
  id: string;
  title: string | null;
  messages: EdaUIMessage[];
};

/** Yüklenen ek (metni sunucuda çıkarıldı; özgün dosya saklanmaz). */
export type StoredFile = {
  id: string;
  name: string;
  fileType: 'pdf' | 'docx' | 'txt' | 'png' | 'jpeg';
  pageCount: number | null;
  chars: number;
  ocr: boolean;
};

/** MCP bağlantı bilgisi: HTTP ucu, yerel anahtar ve stdio başlatma komutu. */
export type McpInfo = {
  url: string;
  anahtar: string;
  stdio: { command: string; args: string[] };
};

/** Dilekçe listesi öğesi. */
export type DocumentListItem = { id: string; baslik: string; guncellendi: number };

/** Editör JSON'u (`@eda/editor` şeması); sunucu her kayıtta doğrular. */
export type DocJson = { type: 'doc'; content?: unknown[]; attrs?: Record<string, unknown> };

export type LoadedDocument = {
  id: string;
  baslik: string;
  belge: DocJson;
  rev: number;
  guncellendi: number;
};

export type SavedDocument = { rev: number; baslik: string; guncellendi: number };

/** UYAP (UDF) çıktısı durumu (Python belge motoru; isteğe bağlı). */
export type UdfStatus = (
  | { durum: 'python_yok'; bulunan: string | null }
  | { durum: 'kurulum_gerekli'; surum: string }
  | { durum: 'kuruluyor' }
  | { durum: 'hazir'; surum: string }
  | { durum: 'hata'; mesaj: string }
) & { gerekenPython: string; indirmeAdresi: string };

export type RestoreResult = { sohbet: number; dilekce: number; ek: number };

export type DecisionSource = 'bedesten' | 'anayasa' | 'uyusmazlik';

/** Gönder öncesi kontrolde adı geçen arşivdeki karar. */
export type PrecheckDecision = { kaynak: DecisionSource; id: string; kunye: string };
export type PrecheckItem =
  | { tur: 'isaret'; metin: string; not: string }
  | { tur: 'maske'; metin: string }
  | {
      tur: 'kunye';
      metin: string;
      durum: 'arsivde' | 'farkli' | 'dogrulanmadi';
      karar?: PrecheckDecision;
      fark?: ('esas' | 'karar' | 'tarih')[];
      dogru?: { esas?: string; karar?: string; tarih?: string };
    }
  | {
      tur: 'alinti';
      metin: string;
      durum: 'bulundu' | 'bulunamadi' | 'denetlenemedi';
      karar?: PrecheckDecision;
    };
export type PrecheckResult = { sorun: number; maddeler: PrecheckItem[] };

export type PartySide = 'muvekkil' | 'karsi' | 'diger';
export type PartyKind = 'kisi' | 'kurum';
export type DateKind = 'sure' | 'durusma';
export type CaseNextDate = { title: string; date: string; kind: DateKind } | null;

export type CaseListItem = {
  id: string;
  baslik: string;
  mahkeme: string | null;
  esasNo: string | null;
  guncellendi: number;
  yakinTarih: CaseNextDate;
};

export type CaseParty = {
  id: string;
  side: PartySide;
  kind: PartyKind;
  name: string;
  tckn: string | null;
  vkn: string | null;
};

export type CaseDateItem = {
  id: string;
  title: string;
  date: string;
  kind: DateKind;
  done: boolean;
};

export type CaseConflict = { caseId: string; caseTitle: string; side: PartySide; name: string };

export type LoadedCase = CaseListItem & {
  notlar: string;
  taraflar: CaseParty[];
  tarihler: CaseDateItem[];
  sohbetler: { id: string; title: string | null; updatedAt: number }[];
  dilekceler: { id: string; title: string; updatedAt: number }[];
};

/** Arşivdeki karar (liste satırı). `snippet` özgün metinden parça ve eşleşme konumları. */
export type ArchiveItem = {
  source: DecisionSource;
  documentId: string;
  shortKunye: string;
  title: string;
  court: string;
  decisionDate: string | null;
  url: string;
  fetchedAt: number;
  snippet: { text: string; marks: [number, number][] } | null;
};

export type ArchiveList = { toplam: number; sayfaBoyu: number; items: ArchiveItem[] };

/** Kararın tam metni (bölümler); `arsivde` yerelde saklandı mı. */
export type ArchivedDecision = {
  arsivde: boolean;
  karar: {
    source: DecisionSource;
    document_id: string;
    court: string;
    chamber: string | null;
    esas_no: string | null;
    karar_no: string | null;
    decision_date: string | null;
    title: string;
    url: string;
    text_status: 'ok' | 'text_unavailable';
    sections: { no: number; role: string; markdown: string | null }[];
  };
};

export type SaveKeyResult =
  | { ok: true; dogrulandi: boolean }
  | { ok: false; neden: 'bicim' | 'gecersiz' };

/** Sunucunun hata zarfından okunan, arayüzde gösterilebilir hata. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

type Fetch = typeof fetch;

/** Hata zarfı `{ error: { code, message } }` biçimindedir; okunamazsa genel ileti döner. */
export async function errorOf(res: Response): Promise<ApiError> {
  let code: string | null = null;
  let message = 'Beklenmeyen bir sorun oluştu. Lütfen tekrar deneyin.';
  try {
    const body = (await res.json()) as { error?: { code?: unknown; message?: unknown } };
    if (typeof body.error?.code === 'string') code = body.error.code;
    if (typeof body.error?.message === 'string' && body.error.message !== '') {
      message = body.error.message;
    }
  } catch {
    // gövde JSON değil: genel ileti kalır
  }
  return new ApiError(res.status, code, message);
}

/** `Content-Disposition` içinden dosya adı (önce RFC 5987 `filename*`, sonra `filename`). */
export function fileNameOf(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  if (star) {
    try {
      return decodeURIComponent(star);
    } catch {
      // bozuk kodlama: düz ada düşülür
    }
  }
  return /filename="([^"]+)"/i.exec(header)?.[1] ?? fallback;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw await errorOf(res);
  return (await res.json()) as T;
}

export function createApi(f: Fetch = (input, init) => fetch(input, init)) {
  const send = (path: string, init?: RequestInit) =>
    f(path, { credentials: 'same-origin', cache: 'no-store', ...init });
  const body = (value: unknown): RequestInit => ({
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
  });
  return {
    durum: async () => json<Durum>(await send('/api/durum')),

    saveKey: async (key: string): Promise<SaveKeyResult> => {
      const res = await send('/api/ayarlar/anahtar', { method: 'PUT', ...body({ apiKey: key }) });
      if (res.status === 422) {
        const b = (await res.json().catch(() => null)) as { neden?: unknown } | null;
        if (b?.neden === 'bicim' || b?.neden === 'gecersiz') return { ok: false, neden: b.neden };
        throw await errorOf(res);
      }
      const ok = await json<{ dogrulandi: boolean }>(res);
      return { ok: true, dogrulandi: ok.dogrulandi };
    },

    removeKey: async () => {
      const res = await send('/api/ayarlar/anahtar', { method: 'DELETE' });
      if (!res.ok) throw await errorOf(res);
    },

    createConversation: async (input: { dosyaId?: string } = {}) =>
      json<{ id: string }>(
        await send(
          '/api/sohbetler',
          input.dosyaId ? { method: 'POST', ...body(input) } : { method: 'POST' },
        ),
      ),

    listConversations: async () =>
      (await json<{ items: ConversationListItem[] }>(await send('/api/sohbetler'))).items,

    loadConversation: async (id: string) =>
      json<LoadedConversation>(await send(`/api/sohbetler/${encodeURIComponent(id)}`)),

    deleteConversation: async (id: string) => {
      const res = await send(`/api/sohbetler/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw await errorOf(res);
    },

    listDocuments: async () =>
      (await json<{ items: DocumentListItem[] }>(await send('/api/belgeler'))).items,

    /** Boş dilekçe ya da sohbetteki yanıttan (markdown) dilekçe. */
    createDocument: async (input: { baslik?: string; markdown?: string; dosyaId?: string } = {}) =>
      json<LoadedDocument>(await send('/api/belgeler', { method: 'POST', ...body(input) })),

    loadDocument: async (id: string) =>
      json<LoadedDocument>(await send(`/api/belgeler/${encodeURIComponent(id)}`)),

    saveDocument: async (id: string, input: { rev: number; baslik?: string; belge?: DocJson }) =>
      json<SavedDocument>(
        await send(`/api/belgeler/${encodeURIComponent(id)}`, { method: 'PUT', ...body(input) }),
      ),

    deleteDocument: async (id: string) => {
      const res = await send(`/api/belgeler/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw await errorOf(res);
    },

    listCases: async () =>
      (await json<{ items: CaseListItem[] }>(await send('/api/dosyalar'))).items,

    createCase: async (input: { baslik?: string; mahkeme?: string; esasNo?: string } = {}) =>
      json<LoadedCase>(await send('/api/dosyalar', { method: 'POST', ...body(input) })),

    loadCase: async (id: string) =>
      json<LoadedCase>(await send(`/api/dosyalar/${encodeURIComponent(id)}`)),

    saveCase: async (
      id: string,
      input: { baslik?: string; mahkeme?: string | null; esasNo?: string | null; notlar?: string },
    ) =>
      json<LoadedCase>(
        await send(`/api/dosyalar/${encodeURIComponent(id)}`, { method: 'PUT', ...body(input) }),
      ),

    deleteCase: async (id: string) => {
      const res = await send(`/api/dosyalar/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw await errorOf(res);
    },

    addParty: async (
      caseId: string,
      input: { rol: PartySide; tur: PartyKind; ad: string; tckn?: string; vkn?: string },
    ) =>
      json<{ taraf: CaseParty; catismalar: CaseConflict[] }>(
        await send(`/api/dosyalar/${encodeURIComponent(caseId)}/taraflar`, {
          method: 'POST',
          ...body(input),
        }),
      ),

    removeParty: async (caseId: string, partyId: string) => {
      const res = await send(
        `/api/dosyalar/${encodeURIComponent(caseId)}/taraflar/${encodeURIComponent(partyId)}`,
        { method: 'DELETE' },
      );
      if (!res.ok && res.status !== 404) throw await errorOf(res);
    },

    addCaseDate: async (caseId: string, input: { baslik: string; tarih: string; tur: DateKind }) =>
      json<CaseDateItem>(
        await send(`/api/dosyalar/${encodeURIComponent(caseId)}/tarihler`, {
          method: 'POST',
          ...body(input),
        }),
      ),

    setCaseDateDone: async (caseId: string, dateId: string, tamam: boolean) => {
      const res = await send(
        `/api/dosyalar/${encodeURIComponent(caseId)}/tarihler/${encodeURIComponent(dateId)}`,
        { method: 'PUT', ...body({ tamam }) },
      );
      if (!res.ok) throw await errorOf(res);
    },

    removeCaseDate: async (caseId: string, dateId: string) => {
      const res = await send(
        `/api/dosyalar/${encodeURIComponent(caseId)}/tarihler/${encodeURIComponent(dateId)}`,
        { method: 'DELETE' },
      );
      if (!res.ok && res.status !== 404) throw await errorOf(res);
    },

    /** Word/UDF öncesi kontrol: künye arşivle, alıntı karar metniyle; kalan işaret ve etiketler. */
    checkDocument: async (id: string) =>
      json<PrecheckResult>(await send(`/api/belgeler/${encodeURIComponent(id)}/kontrol`)),

    searchArchive: async (q: string, sayfa = 1) =>
      json<ArchiveList>(
        await send(
          `/api/kararlar?q=${encodeURIComponent(q)}&sayfa=${encodeURIComponent(String(sayfa))}`,
        ),
      ),

    /** Karar arşivdeyse oradan; değilse bir kez resmî portaldan getirilip arşive yazılır. */
    loadDecision: async (source: DecisionSource, documentId: string) =>
      json<ArchivedDecision>(
        await send(`/api/kararlar/${source}/${encodeURIComponent(documentId)}`),
      ),

    deleteDecision: async (source: DecisionSource, documentId: string) => {
      const res = await send(`/api/kararlar/${source}/${encodeURIComponent(documentId)}`, {
        method: 'DELETE',
      });
      if (!res.ok && res.status !== 404) throw await errorOf(res);
    },

    /** Yedekten geri yükleme: mevcut sohbet ve dilekçeler yedektekilerle değişir. */
    restoreBackup: async (file: File) => {
      const form = new FormData();
      form.set('dosya', file, file.name);
      return json<RestoreResult>(
        await send('/api/yedek/geri-yukle', { method: 'POST', body: form }),
      );
    },

    udfStatus: async () => json<UdfStatus>(await send('/api/udf')),

    setupUdf: async () => json<UdfStatus>(await send('/api/udf/kur', { method: 'POST' })),

    /** UDF baytları ve sunucunun verdiği dosya adı; hazır değilse sunucunun Türkçe iletisiyle ApiError. */
    downloadUdf: async (id: string): Promise<{ blob: Blob; fileName: string }> => {
      const res = await send(`/api/belgeler/${encodeURIComponent(id)}/udf`);
      if (!res.ok) throw await errorOf(res);
      return {
        blob: await res.blob(),
        fileName: fileNameOf(res.headers.get('content-disposition'), 'dilekce.udf'),
      };
    },

    mcpInfo: async () => json<McpInfo>(await send('/api/mcp')),

    rotateMcp: async () => json<McpInfo>(await send('/api/mcp/yenile', { method: 'POST' })),

    uploadFile: async (file: File, signal?: AbortSignal): Promise<StoredFile> => {
      const form = new FormData();
      form.set('dosya', file, file.name);
      return json<StoredFile>(
        await send('/api/ekler', { method: 'POST', body: form, ...(signal ? { signal } : {}) }),
      );
    },

    removeFile: async (id: string) => {
      await send(`/api/ekler/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },

    stopTurn: async (id: string, messageId: string) => {
      await send(`/api/sohbetler/${encodeURIComponent(id)}/durdur`, {
        method: 'POST',
        ...body({ messageId }),
      });
    },
  };
}

export type Api = ReturnType<typeof createApi>;

export const turnUrl = (conversationId: string) =>
  `/api/sohbetler/${encodeURIComponent(conversationId)}/mesajlar`;

/** Word indirme adresi (aynı kökenden GET; sunucu `Content-Disposition` ile dosya adını verir). */
export const wordUrl = (documentId: string) =>
  `/api/belgeler/${encodeURIComponent(documentId)}/word`;

/** Yedek indirme adresi (tarihli dosya adını sunucu verir). */
export const BACKUP_URL = '/api/yedek';
