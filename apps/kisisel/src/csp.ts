// İçerik Güvenlik Politikası (CSP). Next statik dışa aktarımı sayfa verisini satır içi <script>
// öğeleriyle taşır; `'unsafe-inline'` yerine her HTML dosyasındaki satır içi betiklerin SHA-256
// özetleri politikaya yazılır. Böylece yalnız derlemenin ürettiği betikler çalışır; model yanıtına
// veya sayfaya sızan bir betik çalışmaz.
import { createHash } from 'node:crypto';

const BASE = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
];

/** HTML dışı yanıtlar ve API: hiçbir satır içi betiğe izin yok. */
export const STRICT_CSP = ["script-src 'self'", ...BASE].join('; ');

const INLINE_SCRIPT = /<script(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

/** HTML içindeki satır içi (src'siz) betiklerin `'sha256-…'` özetleri, ilk geçiş sırasıyla. */
export function inlineScriptHashes(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(INLINE_SCRIPT)) {
    const body = m[1] ?? '';
    if (body === '') continue;
    out.add(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`);
  }
  return [...out];
}

export function cspForHtml(html: string): string {
  const hashes = inlineScriptHashes(html);
  return [`script-src 'self'${hashes.length > 0 ? ` ${hashes.join(' ')}` : ''}`, ...BASE].join(
    '; ',
  );
}
