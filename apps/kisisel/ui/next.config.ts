// Kişisel arayüz: statik dışa aktarım (`out/`). Sunucu yoktur; kişisel uygulamanın Hono sunucusu bu
// dosyaları 127.0.0.1'den sunar. Tasarım sistemi kurumsal web ile aynıdır (@eda/ui).
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

const config: NextConfig = {
  output: 'export',
  turbopack: { root: repoRoot },
  transpilePackages: ['@eda/contracts', '@eda/ui', '@eda/legal'],
  images: { unoptimized: true },
  poweredByHeader: false,
  reactStrictMode: true,
};

export default config;
