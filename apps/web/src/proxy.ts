// Next 16 proxy: her sayfa isteğine nonce'lu CSP koyar (061 §2.3); uygulama alan adında kök yol
// /sohbet'e gider; oturum çerezi olmayan istek uygulama sayfalarında girişe yönlendirilir (iyimser;
// çerezin geçerliliğini api denetler, yetki kararı VERMEZ).
import { type NextRequest, NextResponse } from 'next/server';
import { readEdaEnv } from './config/env.ts';
import { buildCsp, generateNonce, NONCE_HEADER } from './lib/csp.ts';
import { PATH_HEADER } from './lib/login-redirect.ts';
import { safeNext } from './lib/safe-next.ts';
import { APP_PATH_ROOTS } from './lib/session-guard.ts';

/** Oturum gerektiren sayfa kökleri ((app) grubu); istemci 401 kapısıyla ortaktır. */
const PROTECTED = APP_PATH_ROOTS;
const SESSION_COOKIE = '__Host-eda.session_token';

/**
 * Kişisel kurulumda (`EDA_ENV=personal`) olmayan ekranlar: giriş, kayıt, e-posta doğrulama, ikinci adım,
 * parola sıfırlama ve davet. Hepsi yerel oturumu açan `/baslat` ekranına gider.
 */
export const PERSONAL_REPLACED_ROOTS = [
  '/giris',
  '/kayit',
  '/eposta-dogrulama',
  '/iki-adimli',
  '/sifre-sifirla',
  '/davet',
] as const;
export const PERSONAL_START = '/baslat';

const under = (pathname: string, roots: readonly string[]): boolean =>
  roots.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/** Kişisel kurulum yönlendirmesi; yönlendirme gerekmiyorsa `null`. */
export function personalRedirect(
  pathname: string,
  search: URLSearchParams,
  hasSessionCookie: boolean,
): string | null {
  if (pathname === '/') return '/sohbet';
  if (under(pathname, PERSONAL_REPLACED_ROOTS)) {
    return `${PERSONAL_START}?sonraki=${encodeURIComponent(safeNext(search.get('sonraki')))}`;
  }
  if (under(pathname, PROTECTED) && !hasSessionCookie) {
    return `${PERSONAL_START}?sonraki=${encodeURIComponent(safeNext(pathname))}`;
  }
  return null;
}

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  const host = request.headers.get('host') ?? '';
  const edaEnv = readEdaEnv();
  if (edaEnv === 'personal') {
    const target = personalRedirect(
      pathname,
      request.nextUrl.searchParams,
      request.cookies.has(SESSION_COOKIE),
    );
    if (target !== null) return NextResponse.redirect(new URL(target, request.url));
  }
  if (pathname === '/' && host.startsWith('app.')) {
    return NextResponse.redirect(new URL('/sohbet', request.url));
  }
  const guarded = PROTECTED.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (guarded && !request.cookies.has(SESSION_COOKIE)) {
    // Yalnız tek yol parçalı güvenli dönüş adresi taşınır (açık yönlendirme yok).
    const next = /^\/[A-Za-z0-9/_-]*$/.test(pathname) ? pathname : '/sohbet';
    const url = new URL('/giris', request.url);
    url.searchParams.set('sonraki', next);
    return NextResponse.redirect(url);
  }
  // Sunucu düzeni (`(app)/layout.tsx`) oturumu doğrularken dönüş adresini bilsin diye yol, istek
  // başlığıyla aktarılır. İstemciden gelen aynı adlı başlık önce silinir; değer yalnız burada yazılır.
  // Nonce ve politika da istek başlığına yazılır: Next, kendi betiklerine nonce'u bu başlıktan ekler;
  // sunucu bileşenleri `x-nonce`'u `headers()` ile okur. İstemci kaynaklı aynı adlı başlıklar atılır.
  const nonce = generateNonce();
  const csp = buildCsp(nonce, edaEnv);
  const headers = new Headers(request.headers);
  headers.delete(PATH_HEADER);
  headers.set(PATH_HEADER, pathname);
  headers.set(NONCE_HEADER, nonce);
  headers.set('content-security-policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', csp);
  return response;
}

// Sayfa istekleri: statik varlıklar, görüntü uç noktası, api ve ön getirme istekleri hariç.
export const config = {
  matcher: [
    {
      source: '/((?!api/|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
