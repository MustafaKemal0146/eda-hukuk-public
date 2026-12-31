// UYAP (UDF) çıktısı: bağımlılık listesi uv.lock ile birebir, Python bulma/kurma/çağırma akışı (sahte alt
// süreçle), HTTP uçları ve gerçek Python 3.14 ile uçtan uca üretim (EDA_UDF_E2E=1 iken; ağ gerektirir).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SourceBackend } from '@eda/ai';
import { ExportRequest } from '@eda/contracts/doc-engine/export';
import { createLogger } from '@eda/observability/logger';
import { unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { createKisiselApp } from '../src/app.ts';
import { DecisionArchive } from '../src/archive.ts';
import { Backup } from '../src/backup.ts';
import { CaseStore } from '../src/cases.ts';
import { loadConfig } from '../src/config/index.ts';
import { createChatDeps } from '../src/deps.ts';
import { DocumentStore } from '../src/documents.ts';
import { udfRequestOf } from '../src/export.ts';
import { FileStore } from '../src/files.ts';
import { Settings } from '../src/settings.ts';
import { Store } from '../src/store.ts';
import {
  PythonUdfEngine,
  type Runner,
  type UdfEngine,
  UdfRenderError,
} from '../src/udf/python-engine.ts';
import { udfRequirements } from '../src/udf/requirements.ts';

const logger = createLogger({ service: 'test', destination: { write: () => undefined } });
const here = (rel: string) => join(import.meta.dirname, rel);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'eda-udf-'));
  dirs.push(d);
  return d;
};

describe('bağımlılık listesi', () => {
  it('py/requirements-udf.txt kök uv.lock ile birebir aynı (özetli, yalnız tekerlek)', () => {
    const lock = readFileSync(here('../../../uv.lock'), 'utf8');
    const file = readFileSync(here('../py/requirements-udf.txt'), 'utf8');
    expect(file).toBe(udfRequirements(lock));
    expect(file).toMatch(/^pydantic==2\.14\.0 \\$/m);
    expect(file.match(/--hash=sha256:[0-9a-f]{64}/g)?.length).toBeGreaterThan(5);
  });

  it('beklenen paket uv.lockta yoksa sessizce eksik liste üretmez', () => {
    expect(() => udfRequirements('[[package]]\nname = "x"\nversion = "1"\n')).toThrow(
      /annotated-types/,
    );
  });
});

type Call = { cmd: string; args: readonly string[]; input?: string };
function fakeRunner(
  answer: (c: Call) => { code: number | null; stdout?: string; stderr?: string },
): Runner & { calls: Call[] } {
  const calls: Call[] = [];
  const run: Runner = async (cmd, args, opts) => {
    const c: Call = { cmd, args, ...(opts.input !== undefined ? { input: opts.input } : {}) };
    calls.push(c);
    const a = answer(c);
    return {
      code: a.code,
      stdout: Buffer.from(a.stdout ?? ''),
      stderr: a.stderr ?? '',
      timedOut: false,
    };
  };
  return Object.assign(run, { calls });
}

const opts = (
  dataDir: string,
  run: Runner,
  extra: Partial<{ python: string; platform: NodeJS.Platform }> = {},
) => ({
  dataDir,
  engineSrc: '/motor/src',
  runner: '/py/udf_render.py',
  requirements: '/py/requirements-udf.txt',
  logger,
  run,
  ...extra,
});

describe('Python belge motoru bağdaştırıcısı', () => {
  it('Python yoksa ya da sürüm farklıysa: python_yok (bulunan sürüm söylenir)', async () => {
    const none = new PythonUdfEngine(
      opts(
        tempDir(),
        fakeRunner(() => ({ code: null })),
      ),
    );
    expect(await none.status()).toEqual({ durum: 'python_yok', bulunan: null });
    const old = new PythonUdfEngine(
      opts(
        tempDir(),
        fakeRunner((c) => (c.cmd === 'python3' ? { code: 0, stdout: '3.12\n' } : { code: null })),
      ),
    );
    expect(await old.status()).toEqual({ durum: 'python_yok', bulunan: '3.12' });
  });

  it('Windows: önce py başlatıcısı (-3.14) denenir', async () => {
    const run = fakeRunner(() => ({ code: null }));
    await new PythonUdfEngine(opts(tempDir(), run, { platform: 'win32' })).status();
    expect(run.calls.map((c) => [c.cmd, c.args[0]])).toEqual([
      ['py', '-3.14'],
      ['python', '-c'],
    ]);
  });

  it('kurulum: sanal ortam + özet doğrulamalı, yalnız tekerlek pip kurulumu; sonra hazır', async () => {
    const dir = tempDir();
    let installed = false;
    const run = fakeRunner((c) => {
      if (c.args.includes('-c'))
        return c.cmd === 'python3.14' ? { code: 0, stdout: '3.14\n' } : { code: null };
      if (c.args.includes('venv')) {
        // gerçek bir sanal ortamın python'u yerine boş dosya (varlık denetimi için)
        const py = join(dir, 'python-ortam', 'bin');
        mkdirSync(py, { recursive: true });
        writeFileSync(join(py, 'python'), '');
        return { code: 0 };
      }
      if (c.args.includes('pip')) {
        installed = true;
        return { code: 0 };
      }
      if (c.args.includes('--check')) return { code: installed ? 0 : 3 };
      return { code: null };
    });
    const engine = new PythonUdfEngine(opts(dir, run));
    expect(await engine.status()).toEqual({ durum: 'kurulum_gerekli', surum: '3.14' });
    const [a, b] = await Promise.all([engine.setup(), engine.setup()]);
    expect(a).toEqual({ durum: 'hazir', surum: '3.14' });
    expect(b).toEqual(a);
    const pip = run.calls.filter((c) => c.args.includes('pip'));
    expect(pip).toHaveLength(1); // tek uçuş
    expect(pip[0]?.args).toEqual(
      expect.arrayContaining([
        '--require-hashes',
        '--only-binary',
        ':all:',
        '-r',
        '/py/requirements-udf.txt',
      ]),
    );
    expect(pip[0]?.cmd).toBe(join(dir, 'python-ortam', 'bin', 'python'));
    expect(await engine.status()).toEqual({ durum: 'hazir', surum: '3.14' });
  });

  it('indirme başarısızsa: yarım ortam silinir, Türkçe ileti, sonraki deneme baştan', async () => {
    const dir = tempDir();
    const run = fakeRunner((c) => {
      if (c.args.includes('-c'))
        return c.cmd === 'python3.14' ? { code: 0, stdout: '3.14' } : { code: null };
      if (c.args.includes('venv')) {
        mkdirSync(join(dir, 'python-ortam', 'bin'), { recursive: true });
        return { code: 0 };
      }
      if (c.args.includes('pip')) return { code: 1, stderr: 'ConnectionError: ağ yok' };
      return { code: 3 };
    });
    const engine = new PythonUdfEngine(opts(dir, run));
    const st = await engine.setup();
    expect(st).toEqual({
      durum: 'hata',
      mesaj: 'Gerekli bileşen indirilemedi. İnternet bağlantınızı kontrol edip yeniden deneyin.',
    });
    expect(existsSync(join(dir, 'python-ortam'))).toBe(false);
    expect(await engine.status()).toEqual(st);
  });

  it('üretim: belge stdin ile gider (komut satırında değil); hata kodu stderr JSONdan okunur', async () => {
    const run = fakeRunner((c) =>
      c.input?.includes('"bozuk"')
        ? { code: 3, stderr: '{"code": "invalid_docast"}' }
        : { code: 0, stdout: 'PK' },
    );
    const engine = new PythonUdfEngine(opts(tempDir(), run));
    expect(Buffer.from(await engine.render('{"gizli":"müvekkil"}')).toString()).toBe('PK');
    expect(run.calls[0]?.args.join(' ')).not.toContain('müvekkil');
    expect(run.calls[0]?.args[0]).toBe('-I');
    await expect(engine.render('{"bozuk":1}')).rejects.toMatchObject({ code: 'invalid_docast' });
    await expect(engine.render('{"bozuk":1}')).rejects.toBeInstanceOf(UdfRenderError);
  });
});

function setup(udf: UdfEngine) {
  const store = Store.open(':memory:');
  const settings = new Settings(store);
  const uuid = () => crypto.randomUUID();
  const files = new FileStore(store);
  const documents = new DocumentStore(store);
  const chat = createChatDeps({
    store,
    settings,
    logger,
    backend: { searchDecisions: async () => ({ results: [] }) } as unknown as SourceBackend,
    attachments: files,
    uuid,
    gateEnv: { edaEnv: 'test', mockLlm: true, devRealLlm: null },
  });
  const app = createKisiselApp({
    port: 8790,
    chat,
    settings,
    verifyKey: async () => 'ok',
    logger,
    version: '0.0.0-test',
    dataDir: '/yok',
    files,
    documents,
    backup: new Backup(store, '/yok'),
    archive: new DecisionArchive(store),
    cases: new CaseStore(store),
    udf,
    ocr: { recognize: async () => '' },
    uiDir: null,
    uuid,
  });
  const req = (path: string, init: RequestInit = {}) =>
    app.request(`http://127.0.0.1:8790${path}`, init);
  return { req, documents };
}

const ready = (render: (json: string) => Promise<Uint8Array>): UdfEngine => ({
  status: async () => ({ durum: 'hazir', surum: '3.14' }),
  setup: async () => ({ durum: 'hazir', surum: '3.14' }),
  render,
});

describe('UYAP HTTP uçları', () => {
  it('Python yokken: durum ucu sürüm ve resmî indirme adresini verir; indirme 503 + Türkçe ileti', async () => {
    const { req, documents } = setup({
      status: async () => ({ durum: 'python_yok', bulunan: '3.12' }),
      setup: async () => ({ durum: 'python_yok', bulunan: '3.12' }),
      render: async () => new Uint8Array(),
    });
    expect(await (await req('/api/udf')).json()).toEqual({
      durum: 'python_yok',
      bulunan: '3.12',
      gerekenPython: '3.14',
      indirmeAdresi: 'https://www.python.org/downloads/',
    });
    const d = documents.create(crypto.randomUUID(), { markdown: 'Metin.' });
    const r = await req(`/api/belgeler/${d.id}/udf`);
    expect(r.status).toBe(503);
    const body = (await r.json()) as { error: { reason: string; message: string } };
    expect(body.error.reason).toBe('python_yok');
    expect(body.error.message).toContain('Python 3.14 gerekiyor (bu bilgisayarda Python 3.12 var)');
  });

  it('hazırken: geçerli ExportRequest gönderilir, .udf adıyla iner', async () => {
    let sent = '';
    const { req, documents } = setup(
      ready(async (json) => {
        sent = json;
        return new Uint8Array([0x50, 0x4b]);
      }),
    );
    const d = documents.create(crypto.randomUUID(), {
      title: 'İhtarname',
      markdown: '# İhtar\n\nMetin.',
    });
    const r = await req(`/api/belgeler/${d.id}/udf`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-disposition')).toContain(encodeURIComponent('İhtarname.udf'));
    const parsed = ExportRequest.parse(JSON.parse(sent));
    expect(parsed.format).toBe('udf');
    expect(parsed.docAst.title).toBe('İhtarname');
    expect(JSON.stringify(parsed.docAst)).toContain('Metin.');
  });

  it('e-imza ibaresi taşıyan dilekçe 422; motor hatası 500 + Word önerisi', async () => {
    const { req, documents } = setup(
      ready(async () => {
        throw new UdfRenderError('export_failed');
      }),
    );
    const bad = documents.create(crypto.randomUUID(), { markdown: 'Bu belge e-imzalıdır.' });
    const r1 = await req(`/api/belgeler/${bad.id}/udf`);
    expect(r1.status).toBe(422);
    expect(((await r1.json()) as { error: { reason: string } }).error.reason).toBe(
      'docast.forbidden_phrase',
    );
    const ok = documents.create(crypto.randomUUID(), { markdown: 'Metin.' });
    const r2 = await req(`/api/belgeler/${ok.id}/udf`);
    expect(r2.status).toBe(500);
    expect(((await r2.json()) as { error: { message: string } }).error.message).toContain(
      'Word olarak indirin',
    );
  });
});

// Gerçek Python 3.14 ve ağ gerekir (PyPI'den pydantic iner). CI'daki kişisel işte ve elle açılır.
// biome-ignore lint/style/noProcessEnv: ağ ve Python gerektiren testin açma anahtarı (yalnız test).
describe.skipIf(process.env.EDA_UDF_E2E !== '1')('gerçek Python ile uçtan uca', () => {
  it('kurulum + gerçek UDF: ZIP içinde content.xml, metin havuzunda dilekçe metni', async () => {
    const dir = tempDir();
    const engine = new PythonUdfEngine({ dataDir: dir, ...loadConfig().udf, logger });
    expect((await engine.status()).durum).toBe('kurulum_gerekli');
    expect(await engine.setup()).toEqual({ durum: 'hazir', surum: '3.14' });
    const store = Store.open(':memory:');
    const d = new DocumentStore(store).create(crypto.randomUUID(), {
      title: 'Kira Tespit Dilekçesi',
      markdown:
        '# KİRA TESPİT DAVASI\n\n**DAVACI:** Ali Veli\n\nKira bedelinin tespitini talep ederiz.',
    });
    const bytes = await engine.render(udfRequestOf(d, crypto.randomUUID()));
    const zip = unzipSync(bytes);
    expect(Object.keys(zip)).toContain('content.xml');
    const xml = new TextDecoder().decode(zip['content.xml']);
    expect(xml).toContain('Kira bedelinin tespitini talep ederiz.');
    expect(xml).toContain('<template');
  }, 300_000);
});
