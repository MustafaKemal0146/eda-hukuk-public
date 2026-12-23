// Kişisel kurulum profili: model yalnız karar ve mevzuat araçlarını görür; sistem istemi ve belge
// niyeti satırları bulunmayan araçları (süre hesabı, dava evrakı, belge hattı) anmaz.
import { PROMPTS } from '@eda/contracts/prompts';
import { describe, expect, it } from 'vitest';
import { chatInstructions, turnFrame } from '../src/prompts/build.ts';
import { loadBundledFixture } from '../src/providers/fixtures.ts';
import { MemoryRefStore, type SourceBackend, type ToolContext } from '../src/tools/context.ts';
import { buildToolSet, newTurnBudget, RESEARCH_TOOL_NAMES } from '../src/tools/execute.ts';

const ABSENT = [
  'calculate_deadline',
  'search_case_files',
  'create_document',
  'edit_document',
  'submit_outline',
];

const ctx: ToolContext = {
  backend: {} as SourceBackend,
  refs: new MemoryRefStore(),
  emit: () => {},
  budget: newTurnBudget(),
  turnRefs: new Set(),
  today: '2026-12-23',
  scope: { sources: [], courtTypes: null },
};

describe('kişisel profil', () => {
  it('araç kümesi yalnız karar ve mevzuat araçları; kurumsal küme değişmez', () => {
    expect(
      Object.keys(buildToolSet(ctx, { strict: false, only: RESEARCH_TOOL_NAMES })).sort(),
    ).toEqual([...RESEARCH_TOOL_NAMES].sort());
    const all = Object.keys(buildToolSet(ctx, { strict: false }));
    for (const name of [...RESEARCH_TOOL_NAMES, ...ABSENT]) expect(all).toContain(name);
  });

  it('sistem istemi bulunmayan araçları anmaz, kilitli kuralların geri kalanı aynen', () => {
    const personal = chatInstructions('personal');
    for (const name of ABSENT) expect(personal).not.toContain(name);
    expect(personal).toContain('8. Son gün hesaplama. Bu kurulumda süre hesaplama aracı yoktur');
    expect(personal).toContain('- search_decisions, get_decision:');
    expect(personal).toContain('Belgeyi her zaman bu blokla ver.');
    // Değişmeyen bölümler kelimesi kelimesine aynı (ör. künye yasağı ve maskeleme kuralı).
    const core = chatInstructions();
    for (const line of core.split('\n').filter((l) => /^(1|2|3|9|12)\. /.test(l))) {
      expect(personal).toContain(line);
    }
    expect(core).toBe(PROMPTS['chat.core'].text);
    expect(PROMPTS['chat.core.personal'].version).toBe(1);
  });

  it('belge niyeti satırı araç anmaz', () => {
    for (const documentIntent of ['draft', 'forbid', 'neutral'] as const) {
      const frame = turnFrame({
        documentIntent,
        documentTools: false,
        modeLabel: 'Müvekkil işi',
        scopeLabel: 'Otomatik',
        sources: [],
        userText: 'soru',
      });
      for (const name of ABSENT) expect(frame).not.toContain(name);
      expect(frame).toContain('Belge isteği:');
    }
    const enterprise = turnFrame({
      documentIntent: 'draft',
      modeLabel: 'Müvekkil işi',
      scopeLabel: 'Otomatik',
      sources: [],
      userText: 'soru',
    });
    expect(enterprise).toContain('create_document');
  });

  it('kişisel örnek senaryo süre motoruna yönlendirmez', () => {
    const text = (loadBundledFixture('chat', 'chat_tool_search_personal')?.steps ?? [])
      .flatMap((s) => s.parts)
      .map((p) => (p.type === 'text-delta' ? p.delta : ''))
      .join('');
    expect(text).not.toContain('süre motoru');
    expect(text).toContain('avukatça hesaplanmalı');
  });
});
