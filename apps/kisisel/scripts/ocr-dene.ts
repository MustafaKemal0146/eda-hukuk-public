// Geliştirme denemesi: gerçek OCR (tesseract.js + tessdata_fast) ile örnek resmi okur.
// Kullanım: node scripts/ocr-dene.ts <resim> [veri-klasörü]
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@eda/observability/logger';
import { extract } from '../src/extract/index.ts';
import { createOcr } from '../src/extract/ocr.ts';

const [file = 'test/fixtures/ocr-ornek.png', dataDir = join(tmpdir(), 'eda-ocr-dene')] =
  process.argv.slice(2);
const ocr = createOcr({ dataDir, logger: createLogger({ service: 'ocr-dene' }) });
const started = Date.now();
const x = await extract(new Uint8Array(readFileSync(file)), file, ocr);
process.stdout.write(`${JSON.stringify({ ms: Date.now() - started, ...x }, null, 1)}\n`);
await ocr.close();
