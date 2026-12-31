// Turdaki canlı arama hakkı kurulum başına ayarlanabilir: kurumsal varsayılan aynı kalır, kişisel kurulum
// daha geniş hak verir. Hak bitince araç hata vermez, modele "elinizdekiyle yanıtlayın" notu döner.
import { CONFIG_DEFAULTS } from '@eda/contracts/config/defaults';
import { describe, expect, it } from 'vitest';
import { MemoryRefStore, type SourceBackend, type ToolContext } from '../src/tools/context.ts';
import { DEFAULT_TURN_LIVE_LIMITS, newTurnBudget } from '../src/tools/execute.ts';
import { searchDecisions } from '../src/tools/handlers/decisions.ts';

let calls = 0;
const backend = {
  searchDecisions: async () => {
    calls += 1;
    return { results: [], hasMore: false, stale: false };
  },
} as unknown as SourceBackend;

const ctxWith = (budget: ToolContext['budget']): ToolContext => ({
  backend,
  refs: new MemoryRefStore(),
  emit: () => {},
  budget,
  turnRefs: new Set(),
  today: '2026-12-31',
  scope: { sources: [], courtTypes: null },
});

const input = {
  query: 'tahliye taahhüdü',
  court_types: null,
  chamber: null,
  date_from: null,
  date_to: null,
  esas_no: null,
  karar_no: null,
  live: true,
  page: null,
} as unknown as Parameters<typeof searchDecisions>[1];

const run = (ctx: ToolContext, n: number) =>
  Promise.all(
    Array.from({ length: n }, (_, i) =>
      searchDecisions(ctx, input, `c${i}`, new AbortController().signal),
    ),
  );

describe('tur canlı arama hakkı', () => {
  it('varsayılan kurumsal değerlerdir (değişmedi)', () => {
    expect(DEFAULT_TURN_LIVE_LIMITS).toEqual({
      liveSearches: CONFIG_DEFAULTS['sources.turnMaxLiveSearches'],
      liveFetches: CONFIG_DEFAULTS['sources.turnMaxLiveFetches'],
    });
    expect(newTurnBudget().liveSearches).toBe(CONFIG_DEFAULTS['sources.turnMaxLiveSearches']);
  });

  it('verilen hak kadar canlı arama kaynağa gider, fazlası nota döner', async () => {
    calls = 0;
    const ctx = ctxWith(newTurnBudget({ liveSearches: 2, liveFetches: 4 }));
    const out = [];
    for (let i = 0; i < 3; i += 1) out.push(...(await run(ctx, 1)));
    expect(calls).toBe(2);
    expect(out[2]?.text).toContain('canlı arama hakkı kullanıldı');
    expect(ctx.budget.liveFetches).toBe(4);
  });
});
