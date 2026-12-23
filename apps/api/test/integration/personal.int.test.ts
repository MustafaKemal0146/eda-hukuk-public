// Kişisel kurulum (`EDA_ENV=personal`) uçtan uca kimlik zinciri (gerçek PostgreSQL + Valkey + Better Auth):
//  - `POST /api/personal/session`: ilk çağrıda yerel kullanıcı ve bireysel büro açılır, imzalı oturum çerezi döner
//  - çerezle `/api/v1/me` ve `/api/v1/ai-keys` (kiracı zorunlu) çalışır: meslek doğrulama ve MFA kişisel kipte
//  - ikinci çağrı yeni kullanıcı açmaz; köken denetimi uygulanır; çerezsiz istek 401
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestingDb, type TestingDb } from '@eda/db/testing';
import { createLogger } from '@eda/observability/logger';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { closeAdmin } from '../../src/admin/db.ts';
import { createAppSurface } from '../../src/app.ts';
import { SESSION_COOKIE } from '../../src/auth/cookies.ts';
import { PERSONAL_EMAIL } from '../../src/auth/personal.ts';
import { closeAuthDbPool } from '../../src/auth/pool.ts';
import { createValkeyClient } from '../../src/clients/valkey.ts';
import { createReadiness } from '../../src/health/ready.ts';
import { type IdentitySetup, setupIdentity } from '../../src/identity.ts';

const APP_URL = 'http://localhost:8790';

let db: TestingDb;
let redis: Redis;
let queueRedis: Redis;
let setup: IdentitySetup;
let app: ReturnType<typeof createAppSurface>['app'];

function call(
  path: string,
  init: { method?: string; cookie?: string; origin?: string | null } = {},
) {
  const headers: Record<string, string> = { 'x-forwarded-for': '127.0.0.1' };
  if (init.origin !== null) headers.origin = init.origin ?? APP_URL;
  if (init.cookie !== undefined) headers.cookie = init.cookie;
  return app.request(`${APP_URL}${path}`, { method: init.method ?? 'GET', headers });
}

function sessionCookie(res: Response): string {
  const c = res.headers.getSetCookie().find((x) => x.startsWith(`${SESSION_COOKIE}=`));
  if (c === undefined) throw new Error('oturum çerezi yok');
  return c.split(';')[0] ?? '';
}

beforeAll(async () => {
  const pg = inject('pg');
  const v = inject('valkey');
  db = createTestingDb(pg);
  const kekFile = readFileSync(join(pg.secretsDir, 'kek_master'), 'utf8');
  redis = createValkeyClient(v, 'eda-api-it-personal');
  queueRedis = createValkeyClient(v, 'eda-api-it-personal-queue');
  await Promise.all([redis.connect(), queueRedis.connect()]);
  const logger = createLogger({ service: 'eda-api-it', level: 'fatal' });
  setup = setupIdentity({
    edaEnv: 'personal',
    appUrl: APP_URL,
    baseURL: APP_URL,
    secret: `test-${randomUUID()}-${randomUUID()}`,
    passkeyRpId: 'localhost',
    kekFileContent: kekFile,
    hmacKey: Buffer.from(randomUUID()),
    redis,
    queueRedis,
    logger,
    rerankEnabled: false,
    maintenance: () => false,
  });
  const state = { draining: false };
  app = createAppSurface({
    surface: 'app',
    logger,
    state,
    maintenanceMode: () => false,
    jsonBodyMaxBytes: 65_536,
    ready: createReadiness({ probes: [], cacheMs: 0, version: 'test', state }),
    identity: setup.surface,
  }).app;
});

afterAll(async () => {
  await setup?.producer.close().catch(() => undefined);
  await Promise.all([redis?.quit(), queueRedis?.quit()]).catch(() => undefined);
  await closeAuthDbPool().catch(() => undefined);
  await closeAdmin().catch(() => undefined);
  await db?.close();
});

describe('kişisel kurulum oturumu', () => {
  let cookie = '';

  it('ilk çağrı yerel kullanıcıyı, bireysel büroyu ve oturumu açar', async () => {
    const res = await call('/api/personal/session', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, created: true });
    cookie = sessionCookie(res);
    const uid = await db.auth.userIdByEmail(PERSONAL_EMAIL);
    expect(uid).not.toBeNull();
    const memberships = await db.auth.memberships(uid as string);
    expect(memberships).toHaveLength(1);
    expect(memberships[0]).toMatchObject({ role: 'owner' });
  });

  it('çerezle /me ve kiracı zorunlu /ai-keys çalışır (doğrulama ve MFA kişisel kipte)', async () => {
    const me = await call('/api/v1/me', { cookie });
    expect(me.status).toBe(200);
    const keys = await call('/api/v1/ai-keys', { cookie });
    expect(keys.status).toBe(200);
    expect(await keys.json()).toMatchObject({ usable: false, platformFallback: false });
  });

  it('ikinci çağrı yeni kullanıcı açmaz, yeni oturum verir', async () => {
    const res = await call('/api/personal/session', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, created: false });
    const uid = (await db.auth.userIdByEmail(PERSONAL_EMAIL)) as string;
    expect(await db.auth.memberships(uid)).toHaveLength(1);
    expect(sessionCookie(res)).not.toBe(cookie);
  });

  it('yabancı köken reddedilir; çerezsiz uygulama ucu 401', async () => {
    const foreign = await call('/api/personal/session', {
      method: 'POST',
      origin: 'https://kotu.example',
    });
    expect(foreign.status).toBe(403);
    expect(foreign.headers.getSetCookie()).toEqual([]);
    expect((await call('/api/v1/me')).status).toBe(401);
  });
});
