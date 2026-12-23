// stdio ↔ HTTP köprüsü: yalnız stdio destekleyen MCP istemcileri (ör. Claude Desktop) için. Kişisel
// kurulumun api konteynerinde çalışır (`docker exec -i <api> node dist/mcp-stdio.js`); stdin'den satır
// satır JSON-RPC okur, yerel `/mcp` ucuna anahtarla iletir, yanıtı stdout'a yazar. Anahtar istemci
// yapılandırmasına hiç yazılmaz: konteynerdeki sır dosyasından okunur. Tanılama yalnız stderr'e gider.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { loadCliEnv } from '../config/load.ts';

type JsonRpcId = string | number | null;
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface BridgeOptions {
  readonly url: string;
  readonly token: string;
  readonly fetch: FetchLike;
  readonly write: (line: string) => void;
  readonly log?: (msg: string) => void;
}

function idOf(msg: unknown): JsonRpcId | undefined {
  if (typeof msg !== 'object' || msg === null || !('id' in msg)) return undefined;
  const id = (msg as { id: unknown }).id;
  return typeof id === 'string' || typeof id === 'number' || id === null ? id : undefined;
}

function rpcError(id: JsonRpcId, message: string): string {
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message } });
}

/** Yanıt gövdesindeki JSON-RPC mesajlarını (JSON veya SSE) sırayla döndürür. */
async function messagesOf(res: Response): Promise<unknown[]> {
  const type = res.headers.get('content-type') ?? '';
  const body = await res.text();
  if (body.trim() === '') return [];
  if (type.includes('text/event-stream')) {
    return body
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .filter((d) => d !== '')
      .map((d) => JSON.parse(d) as unknown);
  }
  const parsed = JSON.parse(body) as unknown;
  return Array.isArray(parsed) ? parsed : [parsed];
}

export function createBridge(opts: BridgeOptions): (line: string) => Promise<void> {
  let protocolVersion: string | null = null;
  return async (line) => {
    if (line.trim() === '') return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      opts.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        }),
      );
      return;
    }
    const id = idOf(msg);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${opts.token}`,
    };
    if (protocolVersion !== null) headers['mcp-protocol-version'] = protocolVersion;
    let res: Response;
    try {
      res = await opts.fetch(opts.url, { method: 'POST', headers, body: line });
    } catch {
      opts.log?.('E.D.A Hukuk sunucusuna ulaşılamadı; kurulum çalışıyor mu?');
      if (id !== undefined) opts.write(rpcError(id, 'E.D.A Hukuk sunucusuna ulaşılamadı.'));
      return;
    }
    if (res.status === 401) {
      opts.log?.('MCP anahtarı reddedildi.');
      if (id !== undefined) opts.write(rpcError(id, 'MCP anahtarı reddedildi.'));
      return;
    }
    let out: unknown[];
    try {
      out = await messagesOf(res);
    } catch {
      if (id !== undefined)
        opts.write(rpcError(id, `Geçersiz sunucu yanıtı (HTTP ${res.status}).`));
      return;
    }
    if (out.length === 0 && !res.ok && id !== undefined) {
      opts.write(rpcError(id, `Sunucu hatası (HTTP ${res.status}).`));
      return;
    }
    for (const m of out) {
      const result = (m as { result?: { protocolVersion?: unknown } }).result;
      if (typeof result?.protocolVersion === 'string') protocolVersion = result.protocolVersion;
      opts.write(JSON.stringify(m));
    }
  };
}

async function main(): Promise<void> {
  // api konteynerinin kendi env'i: anahtar dosyası ve port oradan okunur.
  const env = loadCliEnv();
  if (env.MCP_SERVER_TOKEN_FILE === undefined) {
    process.stderr.write('MCP sunucusu bu kurulumda kapalı (MCP_SERVER_TOKEN_FILE yok).\n');
    process.exit(1);
  }
  let token: string;
  try {
    token = readFileSync(env.MCP_SERVER_TOKEN_FILE, 'utf8').trim();
  } catch {
    process.stderr.write('MCP anahtar dosyası okunamadı.\n');
    process.exit(1);
  }
  const handle = createBridge({
    url: `http://127.0.0.1:${env.API_PORT}/mcp`,
    token,
    fetch: (url, init) => fetch(url, init),
    write: (l) => process.stdout.write(`${l}\n`),
    log: (m) => process.stderr.write(`${m}\n`),
  });
  const pending = new Set<Promise<void>>();
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const p = handle(line).finally(() => pending.delete(p));
    pending.add(p);
  });
  rl.on('close', () => {
    void Promise.allSettled([...pending]).then(() => process.exit(0));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) void main();
