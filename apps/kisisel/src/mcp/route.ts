// `/mcp`: yerel MCP sunucusunun HTTP yolu. Erişim yerel anahtarla (`Authorization: Bearer <anahtar>`,
// özetlerin sabit zamanlı karşılaştırması). Host denetimi (yalnız bu bilgisayar) ve köken denetimi
// (başka siteden tarayıcı isteği) genel katmanda zaten uygulanır; MCP istemcileri tarayıcı değildir.
import { createHash, timingSafeEqual } from 'node:crypto';

export const MCP_PATH = '/mcp';

function digest(v: string): Buffer {
  return createHash('sha256').update(v, 'utf8').digest();
}

export function bearerMatches(header: string | undefined, token: string): boolean {
  if (header === undefined || token.length < 32) return false;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!m?.[1]) return false;
  // Uzunluk sızmasın diye özetler karşılaştırılır.
  return timingSafeEqual(digest(m[1]), digest(token));
}
