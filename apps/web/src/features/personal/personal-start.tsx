'use client';
// Kişisel kurulum açılış ekranı: `POST /api/personal/session` ile yerel oturumu açar, ardından API anahtarı
// durumuna bakar. Anahtar yoksa ilk kurulum için ayarların API anahtarı bölümüne, varsa istenen sayfaya
// gider. Hata olursa nedenini söyler ve yeniden denetir; ham hata metni gösterilmez.
import { Alert, Button } from '@eda/ui';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { personalDestination, startPersonalSession } from './personal-api.ts';

export function PersonalStart({ next }: { next: string }) {
  const t = useTranslations('personal.start');
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  const started = useRef(false);

  const run = useCallback(async () => {
    setFailed(false);
    const ok = await startPersonalSession();
    if (!ok) {
      setFailed(true);
      return;
    }
    router.replace(await personalDestination(next));
    router.refresh();
  }, [next, router]);

  useEffect(() => {
    // Geliştirmede çift çağrıyı önler; oturum açma yinelenmeye dayanıklıdır ama gereksiz istek atılmaz.
    if (started.current) return;
    started.current = true;
    void run();
  }, [run]);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-display text-display-sm font-semibold text-fg">{t('title')}</h1>
      {failed ? (
        <>
          <Alert tone="danger" live>
            {t('failed')}
          </Alert>
          <Button onClick={() => void run()}>{t('retry')}</Button>
        </>
      ) : (
        <p role="status" className="text-body text-fg-muted">
          {t('opening')}
        </p>
      )}
    </div>
  );
}
