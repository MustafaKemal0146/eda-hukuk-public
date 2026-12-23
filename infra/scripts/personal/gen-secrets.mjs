#!/usr/bin/env node
// Kişisel kurulum sırları (EDA_ENV=personal). Yalnız Node yerleşik `crypto` modülünü kullanır: kullanıcının
// bilgisayarında openssl/bash gerekmez; başlatıcı betik bunu `node:24-alpine` konteynırında koşar.
// İdempotent: var olan ve boş olmayan dosya değişmez (veritabanı parolaları ve şifreleme anahtarı korunur).
// Hiçbir sır değeri ekrana yazılmaz; yalnız sayım özeti basılır.
//
// Kullanım: node gen-secrets.mjs <hedef-dizin>
import { generateKeyPairSync, randomBytes, randomInt } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const b64url = (buf) => buf.toString('base64url');

/** `[A-Za-z0-9]` gibi küme üzerinde düzgün dağılımlı rastgele dize (modulo yanlılığı yok). */
export function randomFrom(charset, length) {
  let out = '';
  for (let i = 0; i < length; i += 1) out += charset[randomInt(charset.length)];
  return out;
}

const UPPER_DIGIT = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** VAPID (P-256): özel skaler base64url (32 bayt), genel anahtar sıkıştırılmamış nokta (65 bayt) base64url. */
export function vapidPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const priv = privateKey.export({ format: 'jwk' });
  const pub = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(pub.x, 'base64url'),
    Buffer.from(pub.y, 'base64url'),
  ]);
  return { privateKey: priv.d, publicKey: b64url(point) };
}

/** Ed25519 servis JWT çifti (PEM; PKCS#8 + SPKI). */
export function jwtPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return { privateKey, publicKey };
}

/** Üretilecek sırlar: ad -> üretici. Boş dizeli olanlar kişisel kurulumda kullanılmayan ama compose'un istediği dosyalar. */
export function plan() {
  const p = {};
  const b64url32 = () => b64url(randomBytes(32));
  for (const name of [
    'pg_superuser_password',
    'pg_owner_password',
    'pg_auth_password',
    'pg_app_password',
    'pg_worker_password',
    'pg_jobs_password',
    'pg_readonly_admin_password',
    'pg_backup_password',
    'pg_monitor_password',
    'valkey_api_password',
    'valkey_worker_password',
    'valkey_jobs_password',
    'valkey_cache_api_password',
    'valkey_cache_worker_password',
    'valkey_cache_mcp_password',
    'doc_engine_token',
    'tei_api_key',
    'backup_status_token',
    // Yerel MCP sunucusunun taşıyıcı belirteci (yalnız loopback; başlatıcı MCP istemci ayarına yazar).
    'mcp_token',
  ]) {
    p[name] = b64url32;
  }
  for (const name of ['better_auth_secret', 'better_auth_admin_secret', 'hmac_pseudonym_key']) {
    p[name] = () => randomBytes(32).toString('base64');
  }
  p.kek_master = () => `v1:${randomBytes(32).toString('base64')}`;
  for (const name of ['pgbackrest_cipher_pass', 'restic_password']) {
    p[name] = () => randomBytes(48).toString('base64');
  }
  for (const prefix of ['s3', 's3_audit', 's3_admin']) {
    p[`${prefix}_access_key_id`] = () => randomFrom(UPPER_DIGIT, 20);
    p[`${prefix}_secret_access_key`] = () => randomFrom(ALNUM, 40);
  }
  // Kişisel kurulumda kullanılmayan dış hizmet anahtarları: dosya boş kalır (API anahtarı arayüzden girilir).
  for (const name of [
    'deepseek_api_key',
    'anthropic_api_key',
    'anthropic_eu_api_key',
    'azure_eu_api_key',
    'vertex_credentials',
    'local_llm_api_key',
    'google_client_secret',
    'email_api_key',
    'iyzico_api_key',
    'iyzico_secret_key',
    'backup_s3_access_key_id',
    'backup_s3_secret_access_key',
    'acme_dns_api_token',
    'pgbackrest_ca_crt',
    'pgbackrest_repo_crt',
    'pgbackrest_repo_key',
    'pgbackrest_pg_crt',
    'pgbackrest_pg_key',
  ]) {
    p[name] = () => '';
  }
  return p;
}

const nonEmpty = (path) => existsSync(path) && statSync(path).size > 0;
const present = (path) => existsSync(path);

function put(dir, name, value) {
  const target = join(dir, name);
  const tmp = `${target}.tmp-${process.pid}`;
  writeFileSync(tmp, value, { mode: 0o644 });
  renameSync(tmp, target);
}

/** Sırları üretir; `{ generated, kept }` döner. Boş olması beklenen dosya varsa (boş da olsa) korunur. */
export function generate(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  let generated = 0;
  let kept = 0;
  for (const [name, make] of Object.entries(plan())) {
    const target = join(dir, name);
    const value = make();
    const keep = value === '' ? present(target) : nonEmpty(target);
    if (keep) {
      kept += 1;
      continue;
    }
    put(dir, name, value);
    generated += 1;
  }
  // Eşli anahtarlar birlikte üretilir (biri eksikse ikisi de yenilenir).
  if (
    nonEmpty(join(dir, 'internal_jwt_private_key')) &&
    nonEmpty(join(dir, 'internal_jwt_public_key'))
  ) {
    kept += 2;
  } else {
    const j = jwtPair();
    put(dir, 'internal_jwt_private_key', j.privateKey);
    put(dir, 'internal_jwt_public_key', j.publicKey);
    generated += 2;
  }
  const derived = join(dir, 'derived.env');
  if (nonEmpty(join(dir, 'vapid_private_key')) && nonEmpty(derived)) {
    kept += 2;
  } else {
    const v = vapidPair();
    put(dir, 'vapid_private_key', v.privateKey);
    put(
      dir,
      'derived.env',
      `# Üretildi; yalnız genel değerler, sır içermez.\nVAPID_PUBLIC_KEY=${v.publicKey}\n`,
    );
    generated += 2;
  }
  return { generated, kept };
}

/** `derived.env` içindeki genel VAPID anahtarı (test ve başlatıcı için). */
export function readVapidPublic(dir) {
  const m = /^VAPID_PUBLIC_KEY=([A-Za-z0-9_-]+)$/m.exec(
    readFileSync(join(dir, 'derived.env'), 'utf8'),
  );
  return m ? m[1] : null;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const dir = process.argv[2];
  if (!dir) {
    process.stderr.write('kullanım: node gen-secrets.mjs <hedef-dizin>\n');
    process.exit(2);
  }
  const { generated, kept } = generate(dir);
  process.stdout.write(`sırlar hazır: ${generated} üretildi, ${kept} korundu\n`);
}
