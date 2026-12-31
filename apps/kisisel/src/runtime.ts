// Tek dosya paket (Node SEA) çalışma zamanı. Paketlenmiş uygulamada arayüz, UYAP (UDF) Python betikleri ve
// OCR çekirdeği diske ayrı dosya olarak gelmez: yürütülebilirin içine tek bir zip ("yuk.zip") gömülür.
// İlk açılışta bu zip veri klasörünün altına sürüm ve içerik özetiyle adlandırılmış klasöre açılır;
// sonraki açılışlar açılmış klasörü kullanır. Yarım açılmış klasör kullanılmaz (geçici klasöre açılıp
// tamamlanınca yeniden adlandırılır). Eski sürümlerin klasörleri silinir.
//
// Paket dışında (geliştirme, `node src/main.ts`) `packagedRuntime` null döner; yollar kaynak ağacından
// gelir.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { getAsset, isSea } from 'node:sea';
import { unzipSync } from 'fflate';

export const PAYLOAD_ASSET = 'yuk.zip';
const RUNTIME_DIR = 'uygulama';
const DONE = '.tamam';

export type TesseractModule = Pick<typeof import('tesseract.js'), 'createWorker'>;

export type PackagedRuntime = {
  /** Açılmış yükün kökü. */
  readonly root: string;
  readonly uiDir: string;
  readonly udf: { engineSrc: string; runner: string; requirements: string };
  /** OCR: tesseract.js yükteki node_modules'tan yüklenir (paket içi `require` dosya yükleyemez). */
  readonly loadTesseract: () => Promise<TesseractModule>;
};

/** Zip girdisi güvenli göreli yol mu (kök dışına çıkamaz). */
export function safeEntry(name: string): boolean {
  if (name === '' || isAbsolute(name) || name.includes('\\') || name.includes('\0')) return false;
  const norm = normalize(name);
  return !norm.split(sep).includes('..');
}

/**
 * Zip'i `<taban>/uygulama/<sürüm>-<özet>` klasörüne açar (açılmışsa dokunmaz) ve klasörü döndürür.
 * Aynı anda iki açılış yarışırsa kazananın klasörü kullanılır.
 */
export function extractPayload(zip: Uint8Array, baseDir: string, version: string): string {
  const hash = createHash('sha256').update(zip).digest('hex').slice(0, 12);
  const parent = join(baseDir, RUNTIME_DIR);
  const name = `${version.replace(/[^0-9A-Za-z.-]/g, '_')}-${hash}`;
  const root = join(parent, name);
  if (existsSync(join(root, DONE))) return root;
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  // Tamam işareti olmayan klasör yarım kalmış (ör. elle silinmiş dosya): baştan açılır.
  rmSync(root, { recursive: true, force: true });
  const tmp = `${root}.${process.pid}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  const files = unzipSync(zip);
  for (const [entry, bytes] of Object.entries(files)) {
    if (entry.endsWith('/')) continue;
    if (!safeEntry(entry)) throw new Error(`Paket içeriğinde geçersiz yol: ${entry}`);
    const target = join(tmp, entry);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  writeFileSync(join(tmp, DONE), `${name}\n`);
  try {
    renameSync(tmp, root);
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    if (!existsSync(join(root, DONE))) throw err;
  }
  // Eski sürümlerin açılmış klasörleri (ve yarım kalmış geçici klasörler) temizlenir.
  for (const other of readdirSync(parent)) {
    if (other !== name) rmSync(join(parent, other), { recursive: true, force: true });
  }
  return root;
}

export function runtimeAt(root: string): PackagedRuntime {
  const req = createRequire(join(root, 'node_modules', 'yukleyici.js'));
  return {
    root,
    uiDir: join(root, 'ui'),
    udf: {
      engineSrc: join(root, 'doc-engine'),
      runner: join(root, 'py', 'udf_render.py'),
      requirements: join(root, 'py', 'requirements-udf.txt'),
    },
    loadTesseract: async () => req('tesseract.js') as TesseractModule,
  };
}

/** Paketlenmiş (SEA) çalışıyorsa gömülü yükü açar ve yolları verir; değilse null. */
export function packagedRuntime(dataDir: string, version: string): PackagedRuntime | null {
  if (!isSea()) return null;
  const zip = new Uint8Array(getAsset(PAYLOAD_ASSET));
  return runtimeAt(extractPayload(zip, dataDir, version));
}
