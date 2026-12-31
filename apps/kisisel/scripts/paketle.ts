// Tek dosya paket: Node ve pnpm kurmadan çalışan E.D.A Hukuk yürütülebiliri (Node SEA).
//
//   pnpm --filter @eda/kisisel-ui build      (önce arayüz)
//   node scripts/paketle.ts                  -> dist/eda-hukuk (Windows'ta eda-hukuk.exe)
//
// Adımlar: (1) sunucu kodu tek CJS dosyada toplanır (tsdown); (2) arayüz, UDF Python betikleri, belge
// motoru kaynağı ve OCR çekirdeği (tesseract.js + wasm) tek zip'e ("yük") konur; (3) Node'un SEA blob'u
// üretilir ve bu makinedeki Node yürütülebilirinin kopyasına gömülür (postject). Paket hangi işletim
// sisteminde üretilirse orada çalışır: Windows, macOS ve Linux dosyaları kendi makinelerinde (CI matrisi)
// üretilir. macOS'ta gömme sonrası imza yerel (ad-hoc) yenilenir.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import { build } from 'tsdown';
import { PAYLOAD_ASSET } from '../src/runtime.ts';

const APP = fileURLToPath(new URL('..', import.meta.url));
const REPO = join(APP, '..', '..');
const OUT = join(APP, 'dist');
const WORK = join(OUT, 'paket');
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const exe = process.platform === 'win32' ? 'eda-hukuk.exe' : 'eda-hukuk';

const step = (msg: string) => process.stdout.write(`• ${msg}\n`);

// ---- 1. sunucu kodu: tek CJS dosya (yalnız Node yerleşik modülleri dışarıda kalır) ------------------

/**
 * yargi-mcp valkey Lua betiklerini modül yüklenirken dosyadan okur (`resilience/valkey.ts` `loadLua`;
 * kurumsal yapıda `dist/<ad>.lua` kopyalanır). Tek dosyada yanında dosya yoktur: betik metinleri derleme
 * anında koda gömülür. Okuma satırı değişirse derleme durur (sessizce bozuk paket çıkmaz).
 */
// biome-ignore lint/suspicious/noTemplateCurlyInString: kaynak koddaki satır harfi harfine aranır
const LUA_READ = "readFileSync(new URL(`./${name}.lua`, import.meta.url), 'utf8')";
function inlineLua() {
  return {
    name: 'eda-lua-gom',
    transform(code: string, id: string) {
      if (!id.split(sep).join('/').endsWith('services/yargi-mcp/src/resilience/valkey.ts'))
        return null;
      if (!code.includes(LUA_READ)) {
        throw new Error(
          'valkey.ts Lua okuma satırı değişmiş: paketle.ts eda-lua-gom güncellenmeli',
        );
      }
      const dir = dirname(id);
      const sources = Object.fromEntries(
        readdirSync(dir)
          .filter((f) => f.endsWith('.lua'))
          .map((f) => [f.slice(0, -4), readFileSync(join(dir, f), 'utf8')]),
      );
      const table = `const __EDA_LUA__ = ${JSON.stringify(sources)};\n`;
      const read = `(() => { const s = __EDA_LUA__[name]; if (s === undefined) throw new Error('lua: ' + name); return s; })()`;
      return { code: table + code.replace(LUA_READ, read), map: null };
    },
  };
}

async function bundle(): Promise<string> {
  step('sunucu kodu tek dosyada toplanıyor');
  await build({
    config: false,
    entry: { main: join(APP, 'src', 'main.ts') },
    format: 'cjs',
    platform: 'node',
    target: 'node24',
    outDir: WORK,
    clean: false,
    dts: false,
    sourcemap: false,
    shims: true,
    fixedExtension: true,
    // OCR tesseract.js yükten yüklenir (worker ve wasm dosyalarıyla); paket içine alınmaz.
    external: ['tesseract.js'],
    noExternal: [/^(?!tesseract\.js$)/],
    inlineOnly: false,
    plugins: [inlineLua()],
    // SEA yalnız tek betik çalıştırır: dinamik import'lar (unpdf'in PDF.js'i gibi) ayrı parçaya bölünmez.
    outputOptions: { inlineDynamicImports: true },
    logLevel: 'warn',
  });
  const file = join(WORK, 'main.cjs');
  if (!existsSync(file)) throw new Error('Paket kodu üretilemedi (main.cjs yok)');
  const chunks = readdirSync(WORK).filter((f) => /\.(c|m)?js$/.test(f) && f !== 'main.cjs');
  if (chunks.length > 0) {
    throw new Error(
      `Paket kodu tek dosya değil (${chunks.join(', ')}): SEA ayrı parçaları yükleyemez`,
    );
  }
  return file;
}

// ---- 2. yük (zip) -------------------------------------------------------------------------------------
type Files = Record<string, Uint8Array>;

function addTree(
  files: Files,
  from: string,
  to: string,
  keep: (rel: string) => boolean = () => true,
) {
  for (const name of readdirSync(from)) {
    const abs = join(from, name);
    const rel = relative(from, abs);
    const st = statSync(abs);
    const dest = `${to}/${name}`;
    if (st.isDirectory()) {
      if (name === '__pycache__' || name === 'node_modules') continue;
      addTree(files, abs, dest, (r) => keep(join(rel, r)));
    } else if (st.isFile() && keep(rel)) {
      files[dest] = new Uint8Array(readFileSync(abs));
    }
  }
}

/** tesseract.js ve çalışma zamanı bağımlılıkları (pnpm bağları çözülerek) düz node_modules'a. */
function addTesseract(files: Files): void {
  const seen = new Set<string>();
  const visit = (name: string, fromDir: string) => {
    if (seen.has(name) || name === 'opencollective-postinstall') return;
    seen.add(name);
    const req = createRequire(join(fromDir, 'noop.js'));
    const pkgJson = realpathSync(req.resolve(`${name}/package.json`));
    const dir = dirname(pkgJson);
    const pkg = JSON.parse(readFileSync(pkgJson, 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    addTree(files, dir, `node_modules/${name}`, (rel) => {
      const p = rel.split(sep).join('/');
      if (name === 'tesseract.js') return !p.startsWith('dist/') && !p.startsWith('docs/');
      // Çekirdekler (.js + .wasm); tarayıcı için base64 kopyalar (.wasm.js) alınmaz. tesseract.js işçisi
      // ilk yüklemede OEM'den bağımsız tam çekirdeği de ister, bu yüzden yalnız LSTM çekirdekleri yetmez.
      if (name === 'tesseract.js-core') {
        return (
          p === 'package.json' ||
          p === 'LICENSE' ||
          p === 'index.js' ||
          /^tesseract-core(-simd|-relaxedsimd)?(-lstm)?\.(js|wasm)$/.test(p)
        );
      }
      return !p.endsWith('.md') && !p.endsWith('.map') && !p.endsWith('.d.ts');
    });
    for (const dep of Object.keys(pkg.dependencies ?? {})) visit(dep, dir);
  };
  visit('tesseract.js', APP);
}

function payload(): Uint8Array {
  step('arayüz, UDF betikleri ve OCR çekirdeği yüke ekleniyor');
  const ui = join(APP, 'ui', 'out');
  if (!existsSync(join(ui, 'index.html'))) {
    throw new Error('Arayüz derlenmemiş: önce "pnpm --filter @eda/kisisel-ui build" çalıştırın');
  }
  const files: Files = {};
  addTree(files, ui, 'ui');
  addTree(files, join(APP, 'py'), 'py');
  addTree(
    files,
    join(REPO, 'services', 'doc-engine', 'src'),
    'doc-engine',
    (rel) =>
      rel.endsWith('.py') || rel.endsWith('.json') || rel.endsWith('.ttf') || !rel.includes('.'),
  );
  addTesseract(files);
  if (!Object.keys(files).some((f) => f.startsWith('doc-engine/eda_doc_engine/'))) {
    throw new Error('Belge motoru kaynağı bulunamadı (services/doc-engine/src)');
  }
  return zipSync(files, { level: 6 });
}

// ---- 3. SEA blob ve gömme ------------------------------------------------------------------------------
function postjectBin(): string {
  const req = createRequire(join(APP, 'noop.js'));
  return join(dirname(realpathSync(req.resolve('postject/package.json'))), 'dist', 'cli.js');
}

function inject(main: string, zipFile: string): string {
  step('Node SEA blob üretiliyor');
  const blob = join(WORK, 'sea.blob');
  const seaConfig = join(WORK, 'sea-config.json');
  writeFileSync(
    seaConfig,
    JSON.stringify({
      main,
      output: blob,
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false,
      assets: { [PAYLOAD_ASSET]: zipFile },
    }),
  );
  execFileSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });

  const target = join(OUT, exe);
  rmSync(target, { force: true });
  copyFileSync(process.execPath, target);
  chmodSync(target, 0o755);
  if (process.platform === 'darwin') {
    execFileSync('codesign', ['--remove-signature', target], { stdio: 'inherit' });
  }
  step(`yük ${exe} içine gömülüyor`);
  execFileSync(
    process.execPath,
    [
      postjectBin(),
      target,
      'NODE_SEA_BLOB',
      blob,
      '--sentinel-fuse',
      SEA_FUSE,
      ...(process.platform === 'darwin' ? ['--macho-segment-name', 'NODE_SEA'] : []),
    ],
    { stdio: 'inherit' },
  );
  if (process.platform === 'darwin') {
    execFileSync('codesign', ['--sign', '-', target], { stdio: 'inherit' });
  }
  return target;
}

async function main(): Promise<void> {
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  const code = await bundle();
  const zip = payload();
  const zipFile = join(WORK, PAYLOAD_ASSET);
  writeFileSync(zipFile, zip);
  const target = inject(code, zipFile);
  const bytes = readFileSync(target);
  const sum = createHash('sha256').update(bytes).digest('hex');
  writeFileSync(join(OUT, `${exe}.sha256`), `${sum}  ${exe}\n`);
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  process.stdout.write(
    `\nHazır: ${relative(REPO, target)} (${mb(bytes.length)}; yük ${mb(zip.length)})\nSHA-256: ${sum}\n`,
  );
}

await main();
