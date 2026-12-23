// Kişisel kurulum oturumu (`EDA_ENV=personal`): uygulama tek kişinin kendi bilgisayarında, yalnız loopback
// adreste çalışır. Kayıt, e-posta doğrulaması, meslek başvurusu, parola ve ikinci adım yoktur: sabit
// adresli tek yerel kullanıcı ilk istekte açılır (e-posta doğrulanmış), oturum Better Auth'un kendi
// oturum tablosuna yazılır ve imzalı oturum çerezi döner. Bireysel büro, oturum açılışındaki mevcut
// kancayla (`ensureIndividualOrg`) kurulur; kiracı ayrımı (RLS), maskeleme ve denetim aynen çalışır.
// Bu modül YALNIZ `personal` ortamında bağlanır (app.ts); başka ortamda uç yoktur.
import { createHmac } from 'node:crypto';
import { CONFIG_DEFAULTS } from '@eda/contracts/config/defaults';
import { listMembershipsOfUser } from '@eda/db';
import { eq } from 'drizzle-orm';
import type { TenantDb } from '../middleware/tenant.ts';
import type { AppAuth } from './app-auth.ts';
import { AUTH_TABLES, type AuthDb } from './auth-db.ts';
import { COOKIE_ATTRIBUTES, SESSION_COOKIE } from './cookies.ts';
import { runWithAuthState } from './request-state.ts';

/** Yerel kullanıcının sabit adresi (`.localhost` alanı: dışarıya e-posta gidemez, RFC 6761). */
export const PERSONAL_EMAIL = 'kisisel@eda.localhost';
export const PERSONAL_NAME = 'Kişisel Kullanıcı';

/**
 * Better Auth / better-call imzalı çerez değeri: `<değer>.<base64(HMAC-SHA256(secret, değer))>`,
 * URL kodlanmış (`verifySignedCookieValue`'nun tersi).
 */
export function signCookieValue(value: string, secret: string): string {
  const sig = createHmac('sha256', secret).update(value, 'utf8').digest('base64');
  return encodeURIComponent(`${value}.${sig}`);
}

/** Oturum çerezi başlığı (`__Host-` öneki: Secure, Path=/, Domain yok). */
export function sessionCookieHeader(token: string, secret: string, maxAgeSec: number): string {
  const parts = [
    `${SESSION_COOKIE}=${signCookieValue(token, secret)}`,
    `Max-Age=${maxAgeSec}`,
    `Path=${COOKIE_ATTRIBUTES.path}`,
  ];
  if (COOKIE_ATTRIBUTES.httpOnly) parts.push('HttpOnly');
  if (COOKIE_ATTRIBUTES.secure) parts.push('Secure');
  parts.push(`SameSite=${COOKIE_ATTRIBUTES.sameSite === 'lax' ? 'Lax' : 'Strict'}`);
  return parts.join('; ');
}

export interface PersonalSessionDeps {
  readonly auth: AppAuth;
  readonly db: AuthDb;
  readonly secret: string;
}

export interface PersonalSession {
  /** Yanıta eklenecek `Set-Cookie` değerleri. */
  readonly setCookie: readonly string[];
  readonly userId: string;
  /** Kullanıcı bu çağrıda mı oluşturuldu (ilk açılış). */
  readonly created: boolean;
}

/**
 * Yerel kullanıcıyı (yoksa) açar ve yeni bir uygulama oturumu başlatır. Askıya alınmış/yasaklı kullanıcıda
 * oturum açılmaz (oturum kancası reddeder). Parola hiç tanımlanmaz: hesaba bu uç dışında giriş yoktur.
 */
export async function startPersonalSession(deps: PersonalSessionDeps): Promise<PersonalSession> {
  return runWithAuthState(async () => {
    const ctx = await deps.auth.$context;
    const { users } = AUTH_TABLES;
    let created = false;
    let found = await ctx.internalAdapter.findUserByEmail(PERSONAL_EMAIL);
    if (found === null) {
      await ctx.internalAdapter.createUser(
        { email: PERSONAL_EMAIL, name: PERSONAL_NAME, emailVerified: true },
        { method: 'personal-local' },
      );
      created = true;
      found = await ctx.internalAdapter.findUserByEmail(PERSONAL_EMAIL);
    }
    if (found === null) throw new Error('kişisel kullanıcı oluşturulamadı');
    const userId = found.user.id;
    if (found.user.emailVerified !== true) {
      // Doğrulanmış adres bireysel büro kancasının ön koşuludur.
      await deps.db
        .update(users)
        .set({ emailVerified: true, updatedAt: new Date() })
        .where(eq(users.id, userId));
    }
    // Oturum kancaları (personel/askı denetimi, bireysel büro, aktif büro) burada da koşar.
    const session = await ctx.internalAdapter.createSession(userId);
    const maxAge = CONFIG_DEFAULTS['auth.sessionIdleHours'] * 3600;
    return {
      setCookie: [sessionCookieHeader(session.token, deps.secret, maxAge)],
      userId,
      created,
    };
  });
}

export interface PersonalActorDeps extends PersonalSessionDeps {
  readonly tenantDb: Pick<TenantDb, 'withUserScope'>;
}

/**
 * Yerel MCP sunucusunun adına çalıştığı kullanıcı ve bürosu (`ChatActor`). Kullanıcı ya da bireysel
 * büro henüz yoksa (uygulama hiç açılmadıysa) bir kez oturum başlatılır: kullanıcıyı ve büroyu
 * kuran kancalar yalnız oturum açılışında koşar. Oturum çerezi kullanılmaz.
 */
export async function resolvePersonalActor(
  deps: PersonalActorDeps,
): Promise<{ orgId: string; userId: string }> {
  const activeOrg = async (userId: string): Promise<string | null> => {
    const memberships = await deps.tenantDb.withUserScope({ userId }, (tx) =>
      listMembershipsOfUser(tx, userId),
    );
    return memberships.find((m) => m.status === 'active')?.organizationId ?? null;
  };
  const found = await runWithAuthState(async () => {
    const ctx = await deps.auth.$context;
    return ctx.internalAdapter.findUserByEmail(PERSONAL_EMAIL);
  });
  let userId = found?.user.id ?? null;
  let orgId = userId === null ? null : await activeOrg(userId);
  if (userId === null || orgId === null) {
    userId = (await startPersonalSession(deps)).userId;
    orgId = await activeOrg(userId);
  }
  if (orgId === null) throw new Error('kişisel kullanıcının etkin bürosu yok');
  return { orgId, userId };
}
