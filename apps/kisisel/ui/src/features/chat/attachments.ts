'use client';
// Mesaj ekleri: dosya seçilince hemen yüklenir (metin sunucuda çıkarılır, resimde OCR). Gönderimde
// hazır ekler `eda-file:<id>` dosya parçası olarak mesaja girer; sunucu ilk turda sohbete bağlar.
import type { FileUIPart } from 'ai';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api, StoredFile } from '../../lib/api.ts';

export const MAX_ATTACHMENTS = 5;
export const MAX_FILE_MB = 25;
export const ATTACHMENT_ACCEPT =
  '.pdf,.docx,.txt,.md,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const MIME: Record<StoredFile['fileType'], string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  png: 'image/png',
  jpeg: 'image/jpeg',
};

export const ATTACHMENT_URL_PREFIX = 'eda-file:';

export type AttachmentItem = {
  localId: string;
  name: string;
  image: boolean;
  phase: 'uploading' | 'ready' | 'error';
  file?: StoredFile;
  error?: string;
};

/** Ad uzantısından ön denetim (asıl tür denetimi sunucuda içerikten yapılır). */
export function acceptsName(name: string): boolean {
  return /\.(pdf|docx|txt|md|png|jpe?g)$/i.test(name);
}

export function toFilePart(f: StoredFile): FileUIPart {
  return {
    type: 'file',
    mediaType: MIME[f.fileType],
    filename: f.name,
    url: `${ATTACHMENT_URL_PREFIX}${f.id}`,
  };
}

/** Kullanıcı mesajındaki ek kimlikleri (istek gövdesi `attachments`). */
export function attachmentIdsOf(parts: readonly { type: string; url?: string }[]): string[] {
  return parts.flatMap((p) =>
    p.type === 'file' && typeof p.url === 'string' && p.url.startsWith(ATTACHMENT_URL_PREFIX)
      ? [p.url.slice(ATTACHMENT_URL_PREFIX.length)]
      : [],
  );
}

/** Yapıştırılan ekran görüntüsünün adı: "ekran-goruntusu-2026-12-23-1430.png". */
export function pastedName(date: Date, type: string): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const ext = type === 'image/jpeg' ? 'jpg' : 'png';
  return `ekran-goruntusu-${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}.${ext}`;
}

export function useAttachments(api: Api) {
  const [items, setItems] = useState<AttachmentItem[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const controllers = useRef(new Map<string, AbortController>());

  useEffect(() => {
    const map = controllers.current;
    return () => {
      for (const c of map.values()) c.abort();
    };
  }, []);

  const update = (localId: string, patch: Partial<AttachmentItem>) =>
    setItems((prev) => prev.map((i) => (i.localId === localId ? { ...i, ...patch } : i)));

  const add = useCallback(
    (files: readonly File[]) => {
      const room = MAX_ATTACHMENTS - itemsRef.current.filter((i) => i.phase !== 'error').length;
      const fresh: AttachmentItem[] = [];
      files.forEach((file, index) => {
        const base = {
          localId: crypto.randomUUID(),
          name: file.name,
          image: file.type.startsWith('image/'),
        };
        if (index >= room) {
          fresh.push({
            ...base,
            phase: 'error',
            error: `Bir mesaja en çok ${MAX_ATTACHMENTS} ek.`,
          });
        } else if (!acceptsName(file.name)) {
          fresh.push({
            ...base,
            phase: 'error',
            error: 'Desteklenmeyen tür. PDF, Word, metin veya resim yükleyin.',
          });
        } else if (file.size > MAX_FILE_MB * 1024 * 1024) {
          fresh.push({
            ...base,
            phase: 'error',
            error: `Dosya ${MAX_FILE_MB} MB sınırını aşıyor.`,
          });
        } else {
          fresh.push({ ...base, phase: 'uploading' });
          const controller = new AbortController();
          controllers.current.set(base.localId, controller);
          api
            .uploadFile(file, controller.signal)
            .then((stored) => update(base.localId, { phase: 'ready', file: stored }))
            .catch((err: unknown) => {
              if (controller.signal.aborted) return;
              update(base.localId, {
                phase: 'error',
                error: err instanceof Error ? err.message : 'Dosya yüklenemedi.',
              });
            })
            .finally(() => controllers.current.delete(base.localId));
        }
      });
      setItems((prev) => [...prev, ...fresh]);
    },
    [api],
  );

  const remove = useCallback(
    (localId: string) => {
      const item = itemsRef.current.find((i) => i.localId === localId);
      controllers.current.get(localId)?.abort();
      if (item?.file) void api.removeFile(item.file.id).catch(() => null);
      setItems((prev) => prev.filter((i) => i.localId !== localId));
    },
    [api],
  );

  /** Gönderimden sonra: ekler artık mesajın parçasıdır (sunucudan silinmez). */
  const clear = useCallback(() => setItems([]), []);

  const ready = items.filter((i) => i.phase === 'ready' && i.file).map((i) => i.file as StoredFile);
  const uploading = items.some((i) => i.phase === 'uploading');
  return { items, add, remove, clear, ready, uploading };
}

export type Attachments = ReturnType<typeof useAttachments>;
