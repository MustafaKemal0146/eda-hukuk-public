// Kişisel kurulum sırları (infra/scripts/personal/gen-secrets.mjs): compose'un istediği her sır dosyası,
// biçimler, eşli anahtarların geçerliliği ve idempotentlik. Sır değeri yazdırılmaz.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const SCRIPT = join(ROOT, 'infra', 'scripts', 'personal', 'gen-secrets.mjs');
const run = (dir: string): string => {
  const r = spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, `betik başarısız: ${r.stderr}`);
  return r.stdout;
};
const fresh = () => join(mkdtempSync(join(tmpdir(), 'eda-kisisel-')), 'sirlar');

describe('kişisel kurulum sırları', () => {
  it('compose tabanındaki her sır dosyası üretilir', () => {
    const dir = fresh();
    run(dir);
    const compose = parse(readFileSync(join(ROOT, 'infra/compose/compose.yaml'), 'utf8')) as {
      secrets: Record<string, unknown>;
    };
    for (const name of Object.keys(compose.secrets)) {
      assert.doesNotThrow(() => statSync(join(dir, name)), `${name} yok`);
    }
    assert.ok(statSync(join(dir, 'mcp_token')).size > 0);
  });

  it('biçimler: base64url parolalar, kek sürümü, S3 kümeleri, boş dış anahtarlar', () => {
    const dir = fresh();
    run(dir);
    const read = (n: string) => readFileSync(join(dir, n), 'utf8');
    assert.match(read('pg_app_password'), /^[A-Za-z0-9_-]{43}$/);
    assert.match(read('kek_master'), /^v1:[A-Za-z0-9+/]{43}=$/);
    assert.equal(Buffer.from(read('better_auth_secret'), 'base64').length, 32);
    assert.match(read('s3_access_key_id'), /^[A-Z0-9]{20}$/);
    assert.match(read('s3_secret_access_key'), /^[A-Za-z0-9]{40}$/);
    assert.equal(read('anthropic_api_key'), '');
    assert.equal(read('email_api_key'), '');
    assert.equal(statSync(dir).mode & 0o777, 0o700);
  });

  it('Ed25519 JWT çifti ve VAPID P-256 çifti geçerli', () => {
    const dir = fresh();
    run(dir);
    const priv = createPrivateKey(readFileSync(join(dir, 'internal_jwt_private_key')));
    const pub = createPublicKey(readFileSync(join(dir, 'internal_jwt_public_key')));
    const msg = Buffer.from('eda');
    assert.ok(verify(null, msg, pub, sign(null, msg, priv)));
    const vapidPub = /VAPID_PUBLIC_KEY=([A-Za-z0-9_-]+)/.exec(
      readFileSync(join(dir, 'derived.env'), 'utf8'),
    )?.[1];
    assert.equal(Buffer.from(vapidPub ?? '', 'base64url').length, 65);
    assert.equal(
      Buffer.from(readFileSync(join(dir, 'vapid_private_key'), 'utf8'), 'base64url').length,
      32,
    );
  });

  it('ikinci koşu hiçbir dosyayı değiştirmez; elle doldurulan dosyaya dokunmaz', () => {
    const dir = fresh();
    run(dir);
    const before = readFileSync(join(dir, 'kek_master'), 'utf8');
    writeFileSync(join(dir, 'anthropic_api_key'), 'elle');
    const out = run(dir);
    assert.match(out, /0 üretildi/);
    assert.equal(readFileSync(join(dir, 'kek_master'), 'utf8'), before);
    assert.equal(readFileSync(join(dir, 'anthropic_api_key'), 'utf8'), 'elle');
  });

  it('çıktı sır değeri içermez; dizinsiz çağrı 2 ile çıkar', () => {
    const dir = fresh();
    const out = run(dir);
    assert.ok(!out.includes(readFileSync(join(dir, 'pg_app_password'), 'utf8')));
    assert.equal(spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status, 2);
  });
});
