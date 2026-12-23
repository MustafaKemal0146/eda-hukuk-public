'use client';
// Kişisel kurulum kipi (`EDA_ENV=personal`): sunucu düzeni ortamı okur ve kabuğa verir; istemci ekranları
// (ayarlar, sohbet) kurumsal bölümleri (büro, oturumlar, ikinci adım, bildirim e-postaları) gizlemek için
// bu bağlamı okur. Görünüm kolaylığıdır; yetki kararını api verir.
import { createContext, type ReactNode, useContext } from 'react';

const PersonalModeContext = createContext(false);

export function PersonalModeProvider({
  personal,
  children,
}: {
  personal: boolean;
  children: ReactNode;
}) {
  return <PersonalModeContext.Provider value={personal}>{children}</PersonalModeContext.Provider>;
}

/** Kişisel kurulumda mı (tek kullanıcı, girişsiz, yalnız kendi API anahtarı). */
export function usePersonalMode(): boolean {
  return useContext(PersonalModeContext);
}
