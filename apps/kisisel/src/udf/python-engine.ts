// UYAP (UDF) çıktısı: kurumsal belge motorunu (services/doc-engine, Python) yerelde çağırır. Python isteğe
// bağlıdır: yoksa uygulama yine çalışır, yalnız UDF indirme anlaşılır bir uyarı verir.
//
// Kurulum tek tıktır: kullanıcının Python 3.14'ünden uygulamaya özel bir sanal ortam (`python-ortam`)
// açılır ve gereken tek paket (pydantic ve bağımlılıkları) `uv.lock`taki sürüm ve SHA-256 özetleriyle,
// yalnız hazır tekerlek olarak indirilir. Sistem Python'una hiçbir şey kurulmaz.
// Belge içeriği alt sürece stdin ile gider; komut satırına, günlüğe veya diske yazılmaz.
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { EdaLogger } from '@eda/observability/logger';

export const REQUIRED_PYTHON = '3.14';
export const PYTHON_DOWNLOAD_URL = 'https://www.python.org/downloads/';
const PROBE_TIMEOUT_MS = 8_000;
const SETUP_TIMEOUT_MS = 10 * 60_000;
const RENDER_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export type UdfStatus =
  | { durum: 'python_yok'; bulunan: string | null }
  | { durum: 'kurulum_gerekli'; surum: string }
  | { durum: 'kuruluyor' }
  | { durum: 'hazir'; surum: string }
  | { durum: 'hata'; mesaj: string };

export interface UdfEngine {
  status(): Promise<UdfStatus>;
  /** Sanal ortamı kurar (tek uçuş: eşzamanlı çağrılar aynı kurulumu bekler). */
  setup(): Promise<UdfStatus>;
  /** ExportRequest JSON'u -> UDF baytları. */
  render(requestJson: string): Promise<Uint8Array>;
}

export class UdfRenderError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`UDF üretilemedi (${code})`);
    this.name = 'UdfRenderError';
    this.code = code;
  }
}

type RunResult = { code: number | null; stdout: Buffer; stderr: string; timedOut: boolean };

export type Runner = (
  cmd: string,
  args: readonly string[],
  opts: { input?: string; timeoutMs: number },
) => Promise<RunResult>;

/** Alt süreç: kabuk yok (argümanlar dizi), çıktı üst sınırlı, süre sınırlı. */
export const runProcess: Runner = (cmd, args, { input, timeoutMs }) =>
  new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch {
      resolve({ code: null, stdout: Buffer.alloc(0), stderr: '', timedOut: false });
      return;
    }
    const out: Buffer[] = [];
    let size = 0;
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => {
      size += d.length;
      if (size > MAX_OUTPUT_BYTES) child.kill('SIGKILL');
      else out.push(d);
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (err.length < 8_000) err += d.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ code: null, stdout: Buffer.alloc(0), stderr: err, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out), stderr: err, timedOut });
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input ?? '');
  });

export type PythonEngineOptions = {
  dataDir: string;
  /** services/doc-engine/src */
  engineSrc: string;
  /** apps/kisisel/py/udf_render.py */
  runner: string;
  /** apps/kisisel/py/requirements-udf.txt */
  requirements: string;
  /** Kullanıcının seçtiği Python (EDA_PYTHON); verilirse yalnız o denenir. */
  python?: string | null;
  platform?: NodeJS.Platform;
  logger: EdaLogger;
  run?: Runner;
};

const PROBE = "import sys; print('%d.%d' % sys.version_info[:2])";

export class PythonUdfEngine implements UdfEngine {
  readonly #o: PythonEngineOptions;
  readonly #run: Runner;
  readonly #win: boolean;
  #setup: Promise<UdfStatus> | null = null;
  #ready: string | null = null;
  #lastError: string | null = null;

  constructor(o: PythonEngineOptions) {
    this.#o = o;
    this.#run = o.run ?? runProcess;
    this.#win = (o.platform ?? process.platform) === 'win32';
  }

  get #envDir(): string {
    return join(this.#o.dataDir, 'python-ortam');
  }

  get #envPython(): string {
    return this.#win
      ? join(this.#envDir, 'Scripts', 'python.exe')
      : join(this.#envDir, 'bin', 'python');
  }

  #candidates(): [string, string[]][] {
    if (this.#o.python) return [[this.#o.python, []]];
    return this.#win
      ? [
          ['py', [`-${REQUIRED_PYTHON}`]],
          ['python', []],
        ]
      : [
          [`python${REQUIRED_PYTHON}`, []],
          ['python3', []],
          ['python', []],
        ];
  }

  /** Uygun Python (3.14) ya da bulunan başka sürüm. */
  async #findPython(): Promise<
    { cmd: [string, string[]]; version: string } | { other: string | null }
  > {
    let other: string | null = null;
    for (const [cmd, pre] of this.#candidates()) {
      const r = await this.#run(cmd, [...pre, '-c', PROBE], { timeoutMs: PROBE_TIMEOUT_MS });
      const version = r.code === 0 ? r.stdout.toString('utf8').trim() : '';
      if (version === REQUIRED_PYTHON) return { cmd: [cmd, pre], version };
      if (/^\d+\.\d+$/.test(version)) other ??= version;
    }
    return { other };
  }

  async #envReady(): Promise<boolean> {
    if (!existsSync(this.#envPython)) return false;
    const r = await this.#run(
      this.#envPython,
      ['-I', this.#o.runner, this.#o.engineSrc, '--check'],
      {
        timeoutMs: PROBE_TIMEOUT_MS * 2,
      },
    );
    return r.code === 0;
  }

  async status(): Promise<UdfStatus> {
    if (this.#setup) return { durum: 'kuruluyor' };
    if (this.#ready !== null) return { durum: 'hazir', surum: this.#ready };
    if (await this.#envReady()) {
      this.#ready = REQUIRED_PYTHON;
      return { durum: 'hazir', surum: REQUIRED_PYTHON };
    }
    if (this.#lastError !== null) return { durum: 'hata', mesaj: this.#lastError };
    const found = await this.#findPython();
    if ('other' in found) return { durum: 'python_yok', bulunan: found.other };
    return { durum: 'kurulum_gerekli', surum: found.version };
  }

  setup(): Promise<UdfStatus> {
    this.#setup ??= this.#doSetup().finally(() => {
      this.#setup = null;
    });
    return this.#setup;
  }

  async #doSetup(): Promise<UdfStatus> {
    this.#lastError = null;
    if (await this.#envReady()) {
      this.#ready = REQUIRED_PYTHON;
      return { durum: 'hazir', surum: REQUIRED_PYTHON };
    }
    const found = await this.#findPython();
    if ('other' in found) return { durum: 'python_yok', bulunan: found.other };
    const [cmd, pre] = found.cmd;
    const failed = (mesaj: string, stage: string, stderr: string): UdfStatus => {
      // Yarım ortam bırakılmaz; bir sonraki deneme baştan kurar.
      rmSync(this.#envDir, { recursive: true, force: true });
      this.#lastError = mesaj;
      this.#o.logger.warn({ event: 'udf.setup_failed', stage, detail: stderr.slice(-500) });
      return { durum: 'hata', mesaj };
    };
    rmSync(this.#envDir, { recursive: true, force: true });
    const venv = await this.#run(cmd, [...pre, '-m', 'venv', this.#envDir], {
      timeoutMs: SETUP_TIMEOUT_MS,
    });
    if (venv.code !== 0) {
      return failed(
        'Python sanal ortamı oluşturulamadı. Python kurulumunuzu onarıp yeniden deneyin.',
        'venv',
        venv.stderr,
      );
    }
    const pip = await this.#run(
      this.#envPython,
      [
        '-m',
        'pip',
        'install',
        '--disable-pip-version-check',
        '--no-input',
        '--only-binary',
        ':all:',
        '--require-hashes',
        '-r',
        this.#o.requirements,
      ],
      { timeoutMs: SETUP_TIMEOUT_MS },
    );
    if (pip.code !== 0) {
      return failed(
        'Gerekli bileşen indirilemedi. İnternet bağlantınızı kontrol edip yeniden deneyin.',
        'pip',
        pip.stderr,
      );
    }
    if (!(await this.#envReady())) {
      return failed('Kurulum tamamlandı ama belge motoru çalışmadı.', 'check', '');
    }
    this.#ready = REQUIRED_PYTHON;
    this.#o.logger.info({ event: 'udf.setup_done' });
    return { durum: 'hazir', surum: REQUIRED_PYTHON };
  }

  async render(requestJson: string): Promise<Uint8Array> {
    const r = await this.#run(this.#envPython, ['-I', this.#o.runner, this.#o.engineSrc], {
      input: requestJson,
      timeoutMs: RENDER_TIMEOUT_MS,
    });
    if (r.code === 0 && r.stdout.length > 0) return new Uint8Array(r.stdout);
    let code = r.timedOut ? 'timeout' : 'export_failed';
    try {
      const parsed = JSON.parse(r.stderr) as { code?: unknown };
      if (typeof parsed.code === 'string') code = parsed.code;
    } catch {
      // stderr JSON değil: genel kod kalır
    }
    // Ortam bozulduysa bir sonraki durum sorgusu yeniden denetlesin.
    if (code === 'missing_dependency' || r.code === null) this.#ready = null;
    throw new UdfRenderError(code);
  }
}
