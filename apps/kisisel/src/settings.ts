// Ayarlar: kullanıcının kendi Anthropic API anahtarı ve yerel maskeleme anahtarı. Anahtar yalnız yerel
// depoda (0600) durur; arayüze ve günlüğe asla geri verilmez (yalnız son 4 karakter gösterilir).
import { randomBytes } from 'node:crypto';
import type { Store } from './store.ts';

const API_KEY = 'anthropic_api_key';
const PSEUDONYM_KEY = 'pseudonym_key';
const MCP_TOKEN = 'mcp_token';

/** Kimlik bilgisi taşıyan ayarlar (yedeğe girmez) ve yedekle taşınan ayarlar. */
export const SECRET_SETTING_KEYS = [API_KEY, MCP_TOKEN] as const;
export const CARRIED_SETTING_KEYS = [PSEUDONYM_KEY] as const;
/** Anthropic anahtar biçimi (kurumsal BYOK doğrulamasıyla aynı önek). */
const KEY_PATTERN = /^sk-ant-[A-Za-z0-9_-]{20,200}$/;

export type KeyCheck = 'ok' | 'invalid' | 'unreachable';
/** Anahtarı sağlayıcıda doğrular (model listesi; ücretsiz istek). Testte sahte verilir. */
export type KeyVerifier = (apiKey: string) => Promise<KeyCheck>;

export function anthropicKeyVerifier(fetchImpl: typeof fetch = fetch): KeyVerifier {
  return async (apiKey) => {
    try {
      const res = await fetchImpl('https://api.anthropic.com/v1/models?limit=1', {
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 401 || res.status === 403) return 'invalid';
      return res.ok ? 'ok' : 'unreachable';
    } catch {
      return 'unreachable';
    }
  };
}

export class Settings {
  readonly #store: Store;

  constructor(store: Store) {
    this.#store = store;
  }

  static validFormat(apiKey: string): boolean {
    return KEY_PATTERN.test(apiKey);
  }

  apiKey(): string | null {
    return this.#store.getSetting(API_KEY);
  }

  /** Arayüz için: anahtar var mı ve son 4 karakteri. Anahtarın kendisi dönmez. */
  keyStatus(): { configured: boolean; last4: string | null } {
    const key = this.apiKey();
    return { configured: key !== null, last4: key === null ? null : key.slice(-4) };
  }

  setApiKey(apiKey: string): void {
    if (!Settings.validFormat(apiKey)) throw new Error('geçersiz anahtar biçimi');
    this.#store.setSetting(API_KEY, apiKey);
  }

  clearApiKey(): void {
    this.#store.deleteSetting(API_KEY);
  }

  /** KVKK maskelemesinin takma ad anahtarı: ilk açılışta üretilir, sonra hep aynıdır. */
  pseudonymKey(): Uint8Array {
    let v = this.#store.getSetting(PSEUDONYM_KEY);
    if (v === null) {
      v = randomBytes(32).toString('base64');
      this.#store.setSetting(PSEUDONYM_KEY, v);
    }
    return new Uint8Array(Buffer.from(v, 'base64'));
  }

  /** Yerel MCP (HTTP) erişim anahtarı: ilk istendiğinde üretilir (32 bayt, base64url). */
  mcpToken(): string {
    let v = this.#store.getSetting(MCP_TOKEN);
    if (v === null) v = this.rotateMcpToken();
    return v;
  }

  /** Anahtarı yeniler: eski anahtarla yapılandırılmış istemciler artık bağlanamaz. */
  rotateMcpToken(): string {
    const v = randomBytes(32).toString('base64url');
    this.#store.setSetting(MCP_TOKEN, v);
    return v;
  }
}
