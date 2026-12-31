// UYAP (UDF) çıktısı için Python bağımlılık listesini kök `uv.lock`tan üretir (sürüm + SHA-256 özetleri).
// Kullanıcının bilgisayarında `pip install --require-hashes --only-binary :all:` ile kurulur; böylece
// belge motorunun test edildiği paketlerin birebir aynısı, değiştirilmemiş hâliyle iner.
//   node apps/kisisel/scripts/udf-requirements.ts           -> py/requirements-udf.txt yazar
//   node apps/kisisel/scripts/udf-requirements.ts --check   -> dosya güncel değilse çıkış 1
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { udfRequirements } from '../src/udf/requirements.ts';

const lock = readFileSync(fileURLToPath(new URL('../../../uv.lock', import.meta.url)), 'utf8');
const out = fileURLToPath(new URL('../py/requirements-udf.txt', import.meta.url));
const text = udfRequirements(lock);
if (process.argv.includes('--check')) {
  if (readFileSync(out, 'utf8') !== text) {
    process.stderr.write('py/requirements-udf.txt uv.lock ile uyuşmuyor; betiği çalıştırın.\n');
    process.exit(1);
  }
} else {
  writeFileSync(out, text);
}
