// `[K#]` etiket kuralları (sohbet arayüzleri ortak): kurumsal web ve kişisel uygulama aynı modülü kullanır.
// Ayrıntılı işleme testleri web tarafında (chat-citations.test.ts) çizim ile birlikte durur.
import { describe, expect, it } from 'vitest';
import {
  CITE_TAG,
  citedRefs,
  hideToolNames,
  protectPartialCitation,
  refsFromProps,
  rehypeCitations,
  serializeForCopy,
  splitCitations,
} from '../src/citation-tags/index.ts';

describe('citation-tags', () => {
  it('tam etiketleri böler, yarımı metin bırakır', () => {
    expect(splitCitations('A [K1, K3] b [K')).toEqual([
      { type: 'text', value: 'A ' },
      { type: 'cite', refs: ['K1', 'K3'] },
      { type: 'text', value: ' b [K' },
    ]);
    expect(citedRefs('[K2] x [K1] y [K2]')).toEqual(['K2', 'K1']);
  });

  it('akış sonundaki yarım etiketi korur, kod içinde dokunmaz', () => {
    expect(protectPartialCitation('metin [K3')).toBe('metin &#91;K3');
    expect(protectPartialCitation('`kod [K3')).toBe('`kod [K3');
  });

  it('araç adlarını okunur karşılıkla değiştirir', () => {
    expect(hideToolNames('search_decisions çalıştı')).toBe('karar araması çalıştı');
  });

  it('rehype: metin düğümünü çip öğesine çevirir ve öznitelik okunur', () => {
    const tree = {
      type: 'root',
      children: [{ type: 'element', tagName: 'p', children: [{ type: 'text', value: 'X [K1]' }] }],
    };
    rehypeCitations()(tree);
    const p = tree.children[0] as {
      children: { type: string; tagName?: string; properties?: Record<string, unknown> }[];
    };
    const cite = p.children.find((c) => c.type === 'element' && c.tagName === CITE_TAG);
    expect(cite).toBeDefined();
    expect(refsFromProps({ node: cite })).toEqual(['K1']);
  });

  it('kopyalama: künye ve kaynak listesiyle', () => {
    const out = serializeForCopy(
      'Yanıt [K1].',
      new Map([['K1', { shortKunye: 'TBK m. 315', title: 'Kira' }]]),
      'Kaynaklar',
    );
    expect(out).toBe('Yanıt (TBK m. 315).\n\nKaynaklar\n- TBK m. 315 — Kira\n');
  });
});
