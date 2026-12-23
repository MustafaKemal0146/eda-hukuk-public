// Kişisel kurulum (`EDA_ENV=personal`) web davranışı: proxy yönlendirmeleri, CSP, ayar bölümleri ve
// açılış istekleri. Ağ yok; `fetch` sahte işlevle verilir. Veriler sentetiktir.
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  API_KEY_SETTINGS_HREF,
  personalDestination,
  startPersonalSession,
} from '../src/features/personal/personal-api.ts';
import {
  PERSONAL_TABS,
  SETTINGS_TABS,
  settingsGroupsFor,
  visibleTab,
} from '../src/features/settings/settings-model.ts';
import { buildCsp } from '../src/lib/csp.ts';
import { personalRedirect, proxy } from '../src/proxy.ts';

const SESSION = '__Host-eda.session_token=x';
const req = (path: string, cookie?: string) =>
  new NextRequest(`http://localhost:8790${path}`, {
    headers: { host: 'localhost:8790', ...(cookie ? { cookie } : {}) },
  });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('kişisel kurulum yönlendirmeleri', () => {
  it('kök yol sohbete gider', () => {
    expect(personalRedirect('/', new URLSearchParams(), false)).toBe('/sohbet');
  });

  it('giriş/kayıt/doğrulama ekranları açılışa gider, dönüş yolu korunur', () => {
    for (const p of ['/giris', '/kayit', '/eposta-dogrulama', '/iki-adimli', '/sifre-sifirla']) {
      expect(personalRedirect(p, new URLSearchParams('sonraki=/belgeler'), false)).toBe(
        '/baslat?sonraki=%2Fbelgeler',
      );
    }
    expect(personalRedirect('/davet/abc', new URLSearchParams(), true)).toBe(
      '/baslat?sonraki=%2Fsohbet',
    );
  });

  it('tehlikeli dönüş yolu sohbete düşer (açık yönlendirme yok)', () => {
    for (const bad of ['//kotu.example', 'https://kotu.example', '/a?b=1', '']) {
      expect(personalRedirect('/giris', new URLSearchParams({ sonraki: bad }), false)).toBe(
        '/baslat?sonraki=%2Fsohbet',
      );
    }
  });

  it('çerezsiz uygulama sayfası açılışa, çerezliyse geçer', () => {
    expect(personalRedirect('/ayarlar', new URLSearchParams(), false)).toBe(
      '/baslat?sonraki=%2Fayarlar',
    );
    expect(personalRedirect('/ayarlar', new URLSearchParams(), true)).toBeNull();
    expect(personalRedirect('/baslat', new URLSearchParams(), false)).toBeNull();
    expect(personalRedirect('/gizlilik', new URLSearchParams(), false)).toBeNull();
  });

  it('proxy yalnız EDA_ENV=personal iken kişisel yönlendirme yapar', () => {
    vi.stubEnv('EDA_ENV', 'personal');
    const r = proxy(req('/giris?sonraki=/takvim'));
    expect(r.status).toBe(307);
    expect(new URL(r.headers.get('location') ?? '').pathname).toBe('/baslat');
    expect(proxy(req('/sohbet', SESSION)).headers.get('location')).toBeNull();

    vi.stubEnv('EDA_ENV', 'production');
    const prod = proxy(req('/giris'));
    expect(prod.headers.get('location')).toBeNull();
  });
});

describe('kişisel kurulum CSP', () => {
  it('düz http loopback için upgrade-insecure-requests eklenmez; üretimde eklenir', () => {
    expect(buildCsp('n', 'personal')).not.toContain('upgrade-insecure-requests');
    expect(buildCsp('n', 'production')).toContain('upgrade-insecure-requests');
  });
});

describe('kişisel kurulum ayar bölümleri', () => {
  it('yalnız profil, görünüm ve API anahtarı; boş grup yok', () => {
    const groups = settingsGroupsFor(true);
    expect(groups.flatMap((g) => g.tabs)).toEqual(['profile', 'appearance', 'ai']);
    expect(groups.every((g) => g.tabs.length > 0)).toBe(true);
    expect(
      settingsGroupsFor(false)
        .flatMap((g) => g.tabs)
        .sort(),
    ).toEqual([...SETTINGS_TABS].sort());
  });

  it('gizli bölüm adresi API anahtarına düşer; kurumsalda dokunulmaz', () => {
    for (const tab of SETTINGS_TABS) {
      expect(visibleTab(tab, true)).toBe(PERSONAL_TABS.includes(tab) ? tab : 'ai');
      expect(visibleTab(tab, false)).toBe(tab);
    }
  });
});

describe('kişisel açılış istekleri', () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  it('oturum açma: 200 başarı, hata ve ağ kopması başarısız', async () => {
    const ok = vi.fn(async () => json(200, { ok: true, created: true }));
    expect(await startPersonalSession(ok as unknown as typeof fetch)).toBe(true);
    expect(ok).toHaveBeenCalledWith(
      '/api/personal/session',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(await startPersonalSession((async () => json(403, {})) as unknown as typeof fetch)).toBe(
      false,
    );
    expect(
      await startPersonalSession((async () => {
        throw new TypeError('ağ');
      }) as unknown as typeof fetch),
    ).toBe(false);
  });

  it('anahtar yoksa API anahtarı ayarına, varsa istenen yola gider', async () => {
    const f = (usable: unknown, status = 200) =>
      (async () => json(status, { usable })) as unknown as typeof fetch;
    expect(await personalDestination('/belgeler', f(false))).toBe(API_KEY_SETTINGS_HREF);
    expect(await personalDestination('/belgeler', f(true))).toBe('/belgeler');
    expect(await personalDestination('/belgeler', f(false, 500))).toBe('/belgeler');
    expect(
      await personalDestination('/belgeler', (async () => {
        throw new TypeError('ağ');
      }) as unknown as typeof fetch),
    ).toBe('/belgeler');
  });
});
