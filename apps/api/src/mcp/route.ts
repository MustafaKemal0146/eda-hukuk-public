// `/mcp` (yalnız `EDA_ENV=personal`): yerel MCP sunucusu. Erişim, kurulumda üretilen yerel anahtarla
// (`Authorization: Bearer <anahtar>`, sabit zamanlı karşılaştırma). Kimlik zincirinin (`/api/v1`) ve
// köken denetiminin dışındadır: MCP istemcileri tarayıcı değildir, çerez taşımaz.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { EdaLogger } from '@eda/observability/logger';
import type { Hono } from 'hono';
import type { SurfaceEnv } from '../context/types.ts';
import { MCP_MAX_BODY_BYTES } from './server.ts';

export const MCP_PATH = '/mcp';
/** Kısa anahtar kabul edilmez: kurulum betiği 32 bayt rastgele değer üretir. */
export const MCP_TOKEN_MIN_LENGTH = 32;

function digest(v: string): Buffer {
  return createHash('sha256').update(v, 'utf8').digest();
}

export function bearerMatches(header: string | undefined, token: string): boolean {
  if (header === undefined) return false;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!m?.[1]) return false;
  // Uzunluk sızmasın diye özetler karşılaştırılır.
  return timingSafeEqual(digest(m[1]), digest(token));
}

export function mountMcp(
  app: Hono<SurfaceEnv>,
  opts: { token: string; handler: (req: Request) => Promise<Response>; logger: EdaLogger },
): void {
  if (opts.token.length < MCP_TOKEN_MIN_LENGTH) {
    throw new Error(`MCP anahtarı en az ${MCP_TOKEN_MIN_LENGTH} karakter olmalı`);
  }
  app.all(MCP_PATH, async (c) => {
    if (!bearerMatches(c.req.header('authorization'), opts.token)) {
      opts.logger.warn({ event: 'auth.session.rejected', kind: 'mcp_token' });
      return c.body(null, 401, { 'WWW-Authenticate': 'Bearer realm="eda-mcp"' });
    }
    const declared = Number(c.req.header('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > MCP_MAX_BODY_BYTES) return c.body(null, 413);
    const res = await opts.handler(c.req.raw);
    const headers = new Headers(res.headers);
    headers.set('Cache-Control', 'no-store');
    return new Response(res.body, { status: res.status, headers });
  });
}
