// Kişisel uygulama yapılandırması: veri klasörü ve port. Uygulama yalnız 127.0.0.1'de dinler; dışarıya
// açılmaz. Değerler ortam değişkeniyle değiştirilebilir (EDA_DATA_DIR, EDA_PORT); varsayılanlar işletim
// sisteminin kullanıcıya özel uygulama verisi klasörüdür.
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOST = '127.0.0.1';
export const DEFAULT_PORT = 8790;

export interface KisiselConfig {
  readonly dataDir: string;
  readonly port: number;
  /** Açılışta tarayıcı açılsın mı (`EDA_NO_BROWSER=1` kapatır; testler ve sunucu kullanımı). */
  readonly openBrowser: boolean;
  /** UYAP (UDF) çıktısı: Python belge motoru ve çağırıcı betik (Python isteğe bağlı). */
  readonly udf: {
    readonly engineSrc: string;
    readonly runner: string;
    readonly requirements: string;
    /** `EDA_PYTHON`: belirli bir Python yürütülebiliri; verilmezse PATH'te aranır. */
    readonly python: string | null;
  };
}

const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

export function defaultDataDir(env: NodeJS.ProcessEnv = process.env, os = platform()): string {
  if (os === 'win32')
    return join(env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'EDA Hukuk');
  if (os === 'darwin') return join(homedir(), 'Library', 'Application Support', 'EDA Hukuk');
  return join(env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'eda-hukuk');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): KisiselConfig {
  const port = env.EDA_PORT === undefined ? DEFAULT_PORT : Number(env.EDA_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('EDA_PORT 1024-65535 arasında bir tam sayı olmalı');
  }
  return {
    dataDir: env.EDA_DATA_DIR ?? defaultDataDir(env),
    port,
    openBrowser: env.EDA_NO_BROWSER !== '1',
    udf: {
      engineSrc: env.EDA_DOC_ENGINE_SRC ?? here('../../../../services/doc-engine/src'),
      runner: here('../../py/udf_render.py'),
      requirements: here('../../py/requirements-udf.txt'),
      python: env.EDA_PYTHON ?? null,
    },
  };
}
