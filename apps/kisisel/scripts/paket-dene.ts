// Tek dosya paketin duman testi: dist/eda-hukuk(.exe) gerçek süreç olarak açılır ve uçtan uca denenir.
// Paket kendi başına çalışır; bu betik yalnız deneme sürücüsüdür (CI'da her işletim sisteminde koşar).
//
//   node scripts/paket-dene.ts [--ocr] [--udf]
//
// Denenen: arayüz ve API, MCP stdio komutunun yürütülebilirin kendisi olması ve `--mcp` el sıkışması,
// gömülü yükün açılması, PDF metni (PDF.js paket içinde), dilekçe + Word + gönder öncesi kontrol.
// `--ocr`: resimden yazı (dil verisi indirilir; ağ ister). `--udf`: UYAP çıktısı (Python 3.14 ister).
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(APP, 'dist', process.platform === 'win32' ? 'eda-hukuk.exe' : 'eda-hukuk');
const PORT = 8795;
const BASE = `http://127.0.0.1:${PORT}`;
const withOcr = process.argv.includes('--ocr');
const withUdf = process.argv.includes('--udf');
const data = mkdtempSync(join(tmpdir(), 'eda-paket-'));
// biome-ignore lint/style/noProcessEnv: paket süreci denemenin ortamını (PATH: Python, vekil) devralır
const env = { ...process.env, EDA_NO_BROWSER: '1', EDA_DATA_DIR: data, EDA_PORT: String(PORT) };

function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`BAŞARISIZ: ${msg}`);
  process.stdout.write(`✓ ${msg}\n`);
}

const api = async (path: string, init: RequestInit = {}) =>
  fetch(`${BASE}${path}`, { ...init, headers: { Origin: BASE, ...(init.headers ?? {}) } });

/** Tek sayfalık, tek satır Helvetica metinli en küçük geçerli PDF. */
function pdf(text: string): Uint8Array {
  const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

async function upload(name: string, type: string, bytes: Uint8Array) {
  const form = new FormData();
  form.set('dosya', new File([bytes], name, { type }));
  const res = await api('/api/ekler', { method: 'POST', body: form });
  return { status: res.status, body: (await res.json()) as { chars?: number; ocr?: boolean } };
}

async function waitUp(child: ChildProcess): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (child.exitCode !== null) throw new Error(`Paket kapandı (çıkış ${child.exitCode})`);
    try {
      if ((await api('/api/durum')).ok) return;
    } catch {
      // henüz dinlemiyor
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Paket 20 saniyede açılmadı');
}

/** `--mcp` kipinde el sıkışma: stdout'a JSON-RPC yanıtı gelmeli. */
function mcpHandshake(): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(BIN, ['--mcp'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => {
      p.kill();
      reject(new Error('MCP stdio yanıt vermedi'));
    }, 15_000);
    p.stdout.on('data', (b: Buffer) => {
      out += b.toString('utf8');
      if (out.includes('\n')) {
        clearTimeout(timer);
        p.stdin.end();
        p.kill();
        resolve(out);
      }
    });
    p.on('error', reject);
    p.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'paket-dene', version: '1' },
        },
      })}\n`,
    );
  });
}

const child = spawn(BIN, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
child.stdout?.on('data', (b: Buffer) => {
  log += b.toString('utf8');
});
child.stderr?.on('data', (b: Buffer) => {
  log += b.toString('utf8');
});

try {
  await waitUp(child);
  const durum = (await (await api('/api/durum')).json()) as { veriKlasoru: string };
  check(durum.veriKlasoru === data, 'API açıldı, veri klasörü ortamdan');
  const html = await (await api('/')).text();
  check(html.includes('<html') && html.includes('E.D.A'), 'arayüz gömülü yükten sunuluyor');
  check(readdirSync(join(data, 'uygulama')).length === 1, 'yük veri klasörüne bir kez açıldı');

  const mcp = (await (await api('/api/mcp')).json()) as {
    stdio: { command: string; args: string[] };
  };
  check(
    mcp.stdio.command === BIN && JSON.stringify(mcp.stdio.args) === '["--mcp"]',
    'MCP stdio komutu yürütülebilirin kendisi',
  );
  const hello = await mcpHandshake();
  check(hello.includes('"serverInfo"') && hello.includes('eda-hukuk'), 'MCP stdio el sıkışması');

  const p = await upload('ornek.pdf', 'application/pdf', pdf('Kira sozlesmesi tahliye taahhudu'));
  check(p.status === 201 && (p.body.chars ?? 0) > 20, 'PDF metni okundu (PDF.js paket içinde)');

  const created = (await (
    await api('/api/belgeler', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        markdown: '# Deneme\n\nYargıtay 3. HD E. 2024/1234 K. 2025/5678 kararı.',
      }),
    })
  ).json()) as { id: string };
  const word = await api(`/api/belgeler/${created.id}/word`);
  check(word.ok && (await word.arrayBuffer()).byteLength > 1000, 'Word çıktısı');
  const kontrol = (await (await api(`/api/belgeler/${created.id}/kontrol`)).json()) as {
    maddeler: { tur: string }[];
  };
  check(
    kontrol.maddeler.some((m) => m.tur === 'kunye'),
    'gönder öncesi kontrol künyeyi buldu',
  );

  if (withOcr) {
    const png = new Uint8Array(readFileSync(join(APP, 'test', 'fixtures', 'ocr-ornek.png')));
    const o = await upload('ocr-ornek.png', 'image/png', png);
    check(
      o.status === 201 && o.body.ocr === true && (o.body.chars ?? 0) > 20,
      'resimden yazı (OCR)',
    );
  }
  if (withUdf) {
    const kur = (await (await api('/api/udf/kur', { method: 'POST' })).json()) as { durum: string };
    check(kur.durum === 'hazir', 'UYAP çıktısı kuruldu (Python)');
    const udf = await api(`/api/belgeler/${created.id}/udf`);
    check(udf.ok && (await udf.arrayBuffer()).byteLength > 100, 'UYAP (UDF) çıktısı');
  }
  process.stdout.write('\nPaket duman testi geçti.\n');
} catch (err) {
  process.stderr.write(`${(err as Error).message}\n--- paket çıktısı ---\n${log}\n`);
  process.exitCode = 1;
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
