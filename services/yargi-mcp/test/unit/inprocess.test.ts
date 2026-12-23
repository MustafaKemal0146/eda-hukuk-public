// Süreç içi yargi-mcp (kişisel uygulama): ağsız, JWT'siz; aynı araç listesi ve aynı araç davranışı.
import { MCP_PROTOCOL_VERSION, MCP_TOOL_NAMES } from '@eda/contracts/mcp';
import { createLogger } from '@eda/observability/logger';
import { describe, expect, it, vi } from 'vitest';
import { createReplayTransport } from '../../src/http/fixtures.ts';
import { createInProcessYargi, DEFAULT_SOURCES } from '../../src/inprocess.ts';
import { FIXTURES, NULLS } from '../helpers.ts';

const logger = createLogger({ service: 'test', destination: { write: () => undefined } });

async function call(
  y: ReturnType<typeof createInProcessYargi>,
  method: string,
  params: Record<string, unknown> = {},
) {
  const headers: Record<string, string> = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
    'mcp-method': method,
    'mcp-protocol-version': MCP_PROTOCOL_VERSION,
  };
  if (method === 'tools/call' && typeof params.name === 'string') headers['mcp-name'] = params.name;
  const res = await y.fetch(y.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION,
          'io.modelcontextprotocol/clientInfo': { name: 'test', version: '0.0.0' },
          'io.modelcontextprotocol/clientCapabilities': {},
          'eda/priority': 'interactive',
        },
      },
    }),
  });
  type Body = {
    result: {
      tools: { name: string }[];
      isError?: boolean;
      structuredContent: { results: unknown[] };
    };
  };
  return { status: res.status, body: (await res.json()) as Body };
}

describe('süreç içi yargi-mcp', () => {
  it('araç listesi servisle aynı; ağa çıkmadan kayıtlı aramayı yanıtlar', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const y = createInProcessYargi({
      logger,
      userAgent: 'test',
      transport: createReplayTransport(FIXTURES),
    });
    const list = await call(y, 'tools/list');
    expect(list.status).toBe(200);
    expect(list.body.result.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
    const hit = await call(y, 'tools/call', {
      name: 'search_decisions',
      arguments: {
        source: 'bedesten',
        query: 'tahliye taahhüdü',
        court_types: ['yargitay'],
        page: 1,
        page_size: 10,
        ...NULLS,
      },
    });
    expect(hit.status).toBe(200);
    expect(hit.body.result.isError).toBeFalsy();
    expect(hit.body.result.structuredContent.results.length).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('kapalı kaynak aracı hata döner; varsayılan kaynak kümesi kurumsal compose ile aynı', async () => {
    expect([...DEFAULT_SOURCES]).toEqual(['bedesten', 'anayasa', 'uyusmazlik', 'mevzuat']);
    const y = createInProcessYargi({
      logger,
      userAgent: 'test',
      transport: createReplayTransport(FIXTURES),
      enabledSources: ['mevzuat'],
    });
    const r = await call(y, 'tools/call', {
      name: 'search_decisions',
      arguments: {
        source: 'bedesten',
        query: 'tahliye taahhüdü',
        court_types: ['yargitay'],
        page: 1,
        page_size: 10,
        ...NULLS,
      },
    });
    expect(r.body.result.isError).toBe(true);
  });
});
