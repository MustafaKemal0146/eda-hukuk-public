// Tek dosya paket çalışma zamanı: gömülü yük bir kez açılır, yarım açılmış klasör kullanılmaz, eski
// sürüm klasörleri temizlenir, zip girdisi kök dışına yazamaz. Paket dışında (vitest) SEA yoktur.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { extractPayload, packagedRuntime, runtimeAt, safeEntry } from '../src/runtime.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'eda-runtime-'));
  dirs.push(d);
  return d;
};

const zip = (files: Record<string, string>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));

describe('tek dosya paket yükü', () => {
  it('yük bir kez açılır; ikinci açılış dokunmaz; yeni sürüm eskisini siler', () => {
    const base = temp();
    const z1 = zip({ 'ui/index.html': '<p>1</p>', 'py/udf_render.py': 'print(1)' });
    const root = extractPayload(z1, base, '1.0.0');
    expect(readFileSync(join(root, 'ui', 'index.html'), 'utf8')).toBe('<p>1</p>');
    writeFileSync(join(root, 'ui', 'index.html'), 'elle değişti');
    expect(extractPayload(z1, base, '1.0.0')).toBe(root);
    expect(readFileSync(join(root, 'ui', 'index.html'), 'utf8')).toBe('elle değişti');

    const root2 = extractPayload(zip({ 'ui/index.html': '<p>2</p>' }), base, '1.1.0');
    expect(root2).not.toBe(root);
    expect(existsSync(root)).toBe(false);
    expect(readdirSync(join(base, 'uygulama'))).toEqual([root2.split(/[\\/]/).pop()]);
  });

  it('yarım açılmış klasör (tamam işareti yok) yeniden açılır', () => {
    const base = temp();
    const z = zip({ 'ui/index.html': 'tam' });
    const root = extractPayload(z, base, '1.0.0');
    rmSync(join(root, '.tamam'));
    rmSync(join(root, 'ui', 'index.html'));
    expect(extractPayload(z, base, '1.0.0')).toBe(root);
    expect(readFileSync(join(root, 'ui', 'index.html'), 'utf8')).toBe('tam');
  });

  it('kök dışına çıkan zip girdisi reddedilir, hiçbir şey yazılmaz', () => {
    const base = temp();
    expect(safeEntry('ui/a.js')).toBe(true);
    for (const bad of ['../x', 'ui/../../x', '/etc/x', 'a\\b', ''])
      expect(safeEntry(bad)).toBe(false);
    expect(() => extractPayload(zip({ '../kacak.txt': 'x' }), base, '1.0.0')).toThrow(
      /geçersiz yol/,
    );
    expect(existsSync(join(base, 'kacak.txt'))).toBe(false);
    mkdirSync(join(base, 'uygulama'), { recursive: true });
    expect(readdirSync(join(base, 'uygulama')).filter((n) => !n.endsWith('.tmp'))).toEqual([]);
  });

  it('yollar açılmış yükün içinden; paket dışında çalışma zamanı yok', () => {
    const r = runtimeAt('/veri/uygulama/1.0.0-abc');
    expect(r.uiDir).toBe(join('/veri/uygulama/1.0.0-abc', 'ui'));
    expect(r.udf.runner).toBe(join('/veri/uygulama/1.0.0-abc', 'py', 'udf_render.py'));
    expect(r.udf.engineSrc).toBe(join('/veri/uygulama/1.0.0-abc', 'doc-engine'));
    expect(packagedRuntime(temp(), '1.0.0')).toBeNull();
  });
});
