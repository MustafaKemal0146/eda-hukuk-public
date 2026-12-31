// `uv.lock` (TOML) içinden pydantic ve bağımlılıklarının tekerlek (wheel) özetlerini çıkarır. Tam bir TOML
// ayrıştırıcısı gerekmez: uv.lock biçimi sabittir (`[[package]]` blokları, `name`/`version`, `wheels`
// satırlarında `hash = "sha256:..."`). Beklenen paket bulunamazsa hata verir (sessizce eksik liste olmaz).

/** Belge motorunun saf üretim yolu yalnız pydantic'e dayanır; bunlar onun kapanışıdır. */
export const UDF_PACKAGES = [
  'annotated-types',
  'pydantic',
  'pydantic-core',
  'typing-extensions',
  'typing-inspection',
] as const;

type Pkg = { name: string; version: string; hashes: string[] };

function parse(lock: string): Map<string, Pkg> {
  const out = new Map<string, Pkg>();
  for (const block of lock.split(/^\[\[package\]\]$/m).slice(1)) {
    const name = /^name = "([^"]+)"$/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"$/m.exec(block)?.[1];
    if (!name || !version) continue;
    const wheels = /^wheels = \[([\s\S]*?)^\]$/m.exec(block)?.[1] ?? '';
    const hashes = [...wheels.matchAll(/hash = "(sha256:[0-9a-f]{64})"/g)].map((m) => m[1] ?? '');
    out.set(name, { name, version, hashes });
  }
  return out;
}

export function udfRequirements(lock: string): string {
  const pkgs = parse(lock);
  const lines = [
    '# Üretildi: node apps/kisisel/scripts/udf-requirements.ts (kaynak: uv.lock). Elle düzenlemeyin.',
    '# UYAP (UDF) çıktısı için; Python 3.14 tekerlekleri, özet doğrulamalı kurulur.',
  ];
  for (const name of UDF_PACKAGES) {
    const p = pkgs.get(name);
    if (!p || p.hashes.length === 0) throw new Error(`uv.lock içinde ${name} tekerleği yok`);
    lines.push(`${name}==${p.version} \\`);
    p.hashes.forEach((h, i) => {
      lines.push(`    --hash=${h}${i < p.hashes.length - 1 ? ' \\' : ''}`);
    });
  }
  return `${lines.join('\n')}\n`;
}
