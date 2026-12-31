// Resimdeki yazıyı okuma (OCR): tesseract.js (wasm; Python veya sistem kurulumu gerekmez). Dil verisi
// (Türkçe + İngilizce, tessdata_fast 4.1.0) ilk kullanımda resmî depodan indirilir, SHA-256 özeti
// doğrulanır ve veri klasörüne yazılır; sonraki kullanımlar çevrimdışıdır. Resim bu bilgisayardan
// çıkmaz; indirme isteği yalnız dil dosyasını ister (kullanıcı verisi taşımaz).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EdaLogger } from '@eda/observability/logger';
import type { Worker } from 'tesseract.js';
import { ExtractError, type OcrPort } from './index.ts';

export const TESSDATA_BASE = 'https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0';

/** Sabitlenmiş dil dosyaları: içerik özeti tutmazsa dosya kullanılmaz (indirme tekrarlanır). */
export const TESSDATA: Readonly<Record<'tur' | 'eng', { sha256: string; bytes: number }>> = {
  tur: {
    sha256: '7393381111e1152420fc4092cb44eef4237580d21b92bf30d7d221aad192c6b7',
    bytes: 4550554,
  },
  eng: {
    sha256: '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2',
    bytes: 4113088,
  },
};

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

function valid(file: string, lang: keyof typeof TESSDATA): boolean {
  return existsSync(file) && sha256(readFileSync(file)) === TESSDATA[lang].sha256;
}

/** Dil verisi yoksa (veya bozuksa) indirir ve doğrular; atomik yazar (yarım dosya kalmaz). */
export async function ensureTessdata(
  dir: string,
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): Promise<void> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const lang of Object.keys(TESSDATA) as (keyof typeof TESSDATA)[]) {
    const file = join(dir, `${lang}.traineddata`);
    if (valid(file, lang)) continue;
    let body: Uint8Array;
    try {
      const res = await fetchFn(`${TESSDATA_BASE}/${lang}.traineddata`, {
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      throw new ExtractError('ocr_veri', { cause: err });
    }
    if (sha256(body) !== TESSDATA[lang].sha256) {
      throw new ExtractError('ocr_veri', { cause: new Error(`${lang}: özet tutmadı`) });
    }
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, body, { mode: 0o600 });
    renameSync(tmp, file);
  }
}

/**
 * Tek işçili OCR: işçi ilk resimde açılır, istekler sırayla işlenir. `close` işçiyi kapatır.
 * LSTM kipi (1): tessdata_fast yalnız LSTM verisi içerir.
 */
export function createOcr(opts: {
  dataDir: string;
  logger: EdaLogger;
  fetch?: typeof fetch;
  /**
   * tesseract.js yükleyicisi. Varsayılan paket çözümlemesi; tek dosya pakette yükteki kopyadan yüklenir
   * (`runtime.ts`). Modül ilk resimde yüklenir: OCR kullanılmayan açılışta wasm çekirdeği belleğe girmez.
   */
  loadTesseract?: () => Promise<Pick<typeof import('tesseract.js'), 'createWorker'>>;
}): OcrPort & { close(): Promise<void> } {
  const dir = join(opts.dataDir, 'tessdata');
  let worker: Promise<Worker> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const start = async (): Promise<Worker> => {
    await ensureTessdata(dir, opts.fetch);
    const { createWorker } = await (opts.loadTesseract ?? (() => import('tesseract.js')))();
    return createWorker(['tur', 'eng'], 1, {
      langPath: dir,
      gzip: false,
      // Dil verisini önbelleğe (çalışma klasörüne) yeniden yazma.
      cacheMethod: 'none',
      // İşçi hatası yalnız o isteği reddeder; işleyici verilmezse tesseract.js hatayı
      // ileti dinleyicisinden fırlatır ve tüm uygulama kapanır.
      errorHandler: () => {
        opts.logger.warn({ event: 'ocr.worker_error' });
      },
    });
  };

  return {
    recognize(image) {
      const run = async () => {
        worker ??= start().catch((err: unknown) => {
          worker = null;
          throw err;
        });
        const w = await worker;
        const started = Date.now();
        const { data } = await w.recognize(Buffer.from(image));
        opts.logger.info({ event: 'ocr.done', ms: Date.now() - started, chars: data.text.length });
        return data.text;
      };
      const next = queue.then(run, run);
      queue = next.catch(() => undefined);
      return next;
    },
    async close() {
      const w = worker;
      worker = null;
      if (w) await (await w).terminate().catch(() => undefined);
    },
  };
}
