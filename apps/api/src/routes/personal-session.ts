// `POST /api/personal/session` (yalnız `EDA_ENV=personal`): yerel tek kullanıcı için oturum açar ve imzalı
// oturum çerezini yazar. `/api/v1` kimlik zincirinin dışındadır (oturum yokken çağrılır); köken denetimi
// (`originCheck`, `/api/*`) uygulanır: yalnız uygulamanın kendi sayfasından gelen istek kabul edilir.
// Yanıt kimlik veya belirteç taşımaz.
import type { EdaLogger } from '@eda/observability/logger';
import type { Hono } from 'hono';
import type { PersonalSession } from '../auth/personal.ts';
import type { SurfaceEnv } from '../context/types.ts';

export const PERSONAL_SESSION_PATH = '/api/personal/session';

export function mountPersonalSession(
  app: Hono<SurfaceEnv>,
  personal: { start(): Promise<PersonalSession> },
  logger: EdaLogger,
): void {
  app.post(PERSONAL_SESSION_PATH, async (c) => {
    const s = await personal.start();
    if (s.created) logger.info({ event: 'auth.personal.user_created' });
    for (const cookie of s.setCookie) c.header('Set-Cookie', cookie, { append: true });
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, created: s.created });
  });
}
