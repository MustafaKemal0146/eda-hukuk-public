// Kök yerleşim: lang="tr"; tema `system` ile başlar (ilk boyamada yanıp sönme olmaz), kullanıcının
// seçimi istemcide uygulanır. Satır içi betik yazılmaz; Next'in kendi betikleri sunucuda özetlenir.
import './globals.css';
import { THEME_COLOR_META } from '@eda/ui/tokens';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { fontVariables } from './fonts.ts';

export const metadata: Metadata = {
  title: 'E.D.A. Hukuk',
  description: 'Avukatlar için yapay zekâ çalışma alanı (kişisel)',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  colorScheme: 'light dark',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: THEME_COLOR_META.light },
    { media: '(prefers-color-scheme: dark)', color: THEME_COLOR_META.dark },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="tr" data-theme="system" data-density="comfortable" className={fontVariables}>
      <body className="bg-bg font-sans text-body text-fg antialiased">{children}</body>
    </html>
  );
}
