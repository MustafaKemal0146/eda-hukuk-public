// Kişisel kurulum (`EDA_ENV=personal`) birim testleri (ağsız): imzalı oturum çerezi, meslek doğrulama ve
// MFA kapılarının kişisel kipi, `POST /api/personal/session` ucu.
import { CONFIG_DEFAULTS } from '@eda/contracts/config/defaults';
import { createLogger } from '@eda/observability/logger';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { SESSION_COOKIE, verifySignedCookieValue } from '../src/auth/cookies.ts';
import { sessionCookieHeader, signCookieValue } from '../src/auth/personal.ts';
import type { SessionVar, SurfaceEnv, TenantVar } from '../src/context/types.ts';
import { errorHandler } from '../src/errors/error-handler.ts';
import { mfaGate, requireMfaForClientData } from '../src/middleware/mfa-gate.ts';
import { gateDecision } from '../src/middleware/verification-gate.ts';
import { ME_META } from '../src/routes/me/index.ts';
import { mountPersonalSession, PERSONAL_SESSION_PATH } from '../src/routes/personal-session.ts';
import type { RouteMeta } from '../src/routing/define-route.ts';

const logger = createLogger({ service: 'eda-api-test', level: 'fatal' });
const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';

describe('kişisel oturum çerezi', () => {
  it('imza Better Auth biçimiyle doğrulanır (gidiş-dönüş)', () => {
    const token = 'AbCdEf0123456789AbCdEf0123456789';
    const raw = decodeURIComponent(signCookieValue(token, SECRET));
    expect(verifySignedCookieValue(raw, SECRET)).toBe(token);
    expect(verifySignedCookieValue(raw, `${SECRET}x`)).toBeNull();
  });

  it('başlık __Host- kurallarını sağlar: Secure, Path=/, Domain yok, HttpOnly, SameSite', () => {
    const maxAge = CONFIG_DEFAULTS['auth.sessionIdleHours'] * 3600;
    const h = sessionCookieHeader('tok', SECRET, maxAge);
    expect(h.startsWith(`${SESSION_COOKIE}=`)).toBe(true);
    expect(h).toContain('; Secure');
    expect(h).toContain('; HttpOnly');
    expect(h).toContain('; Path=/');
    expect(h).toContain('; SameSite=Lax');
    expect(h).toContain(`; Max-Age=${maxAge}`);
    expect(h.toLowerCase()).not.toContain('domain=');
  });
});

describe('meslek doğrulama kapısı (kişisel kip)', () => {
  it('kişisel kipte bekleyen başvuru doğrulanmış sayılır; kurumsal kipte reddedilir', () => {
    expect(gateDecision('verified', 'pending_verification', 'GET /x', { personal: true })).toBe(
      null,
    );
    expect(gateDecision('verified', 'pending_verification', 'GET /x')?.code).toBe(
      'AUTH_PENDING_VERIFICATION',
    );
  });

  it('ret ve askı kişisel kipte de uygulanır', () => {
    expect(gateDecision('verified', 'rejected', 'GET /x', { personal: true })?.code).toBe(
      'AUTH_FORBIDDEN',
    );
    expect(gateDecision('verified', 'suspended', 'GET /x', { personal: true })?.code).toBe(
      'AUTH_SUSPENDED',
    );
  });
});

describe('MFA kapısı (kişisel kip)', () => {
  const session: SessionVar = {
    id: '00000000-0000-7000-8000-000000000001',
    userId: '00000000-0000-7000-8000-000000000002',
    createdAt: new Date(),
    mfaLevel: 'none',
    stepUpAt: new Date(),
    activeOrganizationId: '00000000-0000-7000-8000-000000000003',
  };
  const tenant = (personal: boolean): TenantVar => ({
    orgId: '00000000-0000-7000-8000-000000000003',
    userId: session.userId,
    memberRole: 'owner',
    orgKind: 'individual',
    mfaRequiredAll: true,
    ...(personal ? { personal: true as const } : {}),
  });
  const meta: RouteMeta = { ...ME_META, mfa: 'policy', clientData: true };

  function app(t: TenantVar) {
    const a = new Hono<SurfaceEnv>();
    a.use('*', async (c, next) => {
      c.set('requestId', '00000000-0000-7000-8000-00000000000a');
      c.set('routeMeta', meta);
      c.set('session', session);
      c.set('tenant', t);
      await next();
    });
    a.use('*', mfaGate());
    a.get('/x', (c) => {
      requireMfaForClientData(c);
      return c.json({ ok: true });
    });
    a.onError(errorHandler({ logger, surface: 'app' }));
    return a;
  }

  it('kişisel kipte mfa_required_all ve müvekkil verisi anı MFA istemez', async () => {
    expect((await app(tenant(true)).request('/x')).status).toBe(200);
  });

  it('aynı bağlam kurumsal kipte 403 AUTH_MFA_REQUIRED', async () => {
    const r = await app(tenant(false)).request('/x');
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe('AUTH_MFA_REQUIRED');
  });
});

describe('POST /api/personal/session', () => {
  function app(start: () => Promise<{ setCookie: string[]; userId: string; created: boolean }>) {
    const a = new Hono<SurfaceEnv>();
    a.use('*', async (c, next) => {
      c.set('requestId', '00000000-0000-7000-8000-00000000000b');
      await next();
    });
    mountPersonalSession(a, { start }, logger);
    a.onError(errorHandler({ logger, surface: 'app' }));
    return a;
  }

  it('çerezi yazar, gövdede kimlik/belirteç yok, önbelleğe alınmaz', async () => {
    const cookie = sessionCookieHeader('tok', SECRET, 60);
    const r = await app(async () => ({ setCookie: [cookie], userId: 'u1', created: true })).request(
      PERSONAL_SESSION_PATH,
      { method: 'POST' },
    );
    expect(r.status).toBe(200);
    expect(r.headers.getSetCookie()).toEqual([cookie]);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const body = await r.text();
    expect(JSON.parse(body)).toEqual({ ok: true, created: true });
    expect(body).not.toContain('u1');
    expect(body).not.toContain('tok');
  });

  it('GET kabul edilmez', async () => {
    const r = await app(async () => ({ setCookie: [], userId: 'u1', created: false })).request(
      PERSONAL_SESSION_PATH,
    );
    expect(r.status).toBe(404);
  });

  it('oturum açılamazsa hata zarfı döner (çerez yazılmaz)', async () => {
    const r = await app(async () => {
      throw new Error('db down');
    }).request(PERSONAL_SESSION_PATH, { method: 'POST' });
    expect(r.status).toBe(500);
    expect(r.headers.getSetCookie()).toEqual([]);
  });
});
