// Kişisel kurulum açılış istekleri (aynı origin; çerez tarayıcıda kalır, belirteç koda girmez).

/** Ayarların API anahtarı bölümü (ilk kurulum hedefi). */
export const API_KEY_SETTINGS_HREF = '/ayarlar?bolum=yapay-zeka';

/** Yerel oturumu açar; başarıda `true`. Ağ hatası da `false` (ekran yeniden denetir). */
export async function startPersonalSession(fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetcher('/api/personal/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Oturum açıldıktan sonra gidilecek yer: API anahtarı kullanılabilir değilse ayarlar, aksi istenen yol.
 * Anahtar durumu okunamazsa istenen yola gidilir (sohbet ekranı eksik anahtarı ayrıca bildirir).
 */
export async function personalDestination(
  next: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  try {
    const res = await fetcher('/api/v1/ai-keys', {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return next;
    const body = (await res.json()) as { usable?: unknown };
    return body.usable === false ? API_KEY_SETTINGS_HREF : next;
  } catch {
    return next;
  }
}
