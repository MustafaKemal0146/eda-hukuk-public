// Testler için örnek karar belgesi (tüm bölümleri dolu).
import type { DecisionDoc } from '@eda/ai';

export function decisionDoc(
  id: string,
  text: string[],
  over: Partial<DecisionDoc> = {},
): DecisionDoc {
  return {
    source: 'bedesten',
    document_id: id,
    court_type: 'yargitay',
    court: 'Yargıtay',
    chamber: '9. Hukuk Dairesi',
    esas_no: '2020/1234',
    karar_no: '2021/567',
    decision_date: '2021-03-12',
    title: 'Yargıtay 9. Hukuk Dairesi E. 2020/1234 K. 2021/567',
    snippet: null,
    url: `https://mevzuat.adalet.gov.tr/ictihat/${id}`,
    retrieved_at: '2026-12-31',
    text_status: 'ok',
    total_sections: text.length,
    sections: text.map((markdown, i) => ({
      no: i + 1,
      role: i === 0 ? 'kunye' : 'gerekce',
      chars: markdown.length,
      markdown,
    })),
    ...over,
  };
}
