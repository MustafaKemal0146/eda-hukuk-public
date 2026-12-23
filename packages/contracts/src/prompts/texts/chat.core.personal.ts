// İstem `chat.core.personal` sürüm 1: kişisel uygulamanın sistem istemi. `chat.core`tan TÜRETİLİR
// (tek kaynak); yalnız kişisel kurulumda bulunmayan araçlara ilişkin satırlar değişir. Kişisel
// uygulamada yalnız karar ve mevzuat araçları vardır: süre hesabı, dava evrakı ve belge hattı yoktur.
// Her değişiklik bir çapaya bağlıdır; `chat.core` değişip çapa kaybolursa modül yüklenirken hata
// verir (sessizce eski metinle çalışılmaz).
import { text as core } from './chat.core.ts';

const REPLACEMENTS: readonly (readonly [string, string])[] = [
  [
    '8. Süre veya son gün hesaplama. Süre gerektiğinde calculate_deadline aracını çağır ve sonucunu (son gün, dayanak, adımlar) değiştirmeden aktar. Araç sonuç vermezse süre yazma; eksik bilgiyi sor.',
    '8. Son gün hesaplama. Bu kurulumda süre hesaplama aracı yoktur: tarih hesaplayıp son gün yazma ve kullanıcıyı bir süre aracına yönlendirme. Sürenin uzunluğunu yalnız getirdiğin madde metnine dayanarak belirt; başlangıç olayını göster ve son günün avukatça hesaplanması gerektiğini söyle.',
  ],
  ['- search_case_files: yalnız DAVA BAĞLAMI varsa dava evrakında ara.\n', ''],
  ['- calculate_deadline: her süre hesabı için.\n', ''],
  ['- create_document: yeni dilekçe, ihtarname veya mütalaa taslağı istendiğinde.\n', ''],
  [
    '- edit_document: açık bir belgede değişiklik istendiğinde; yalnız öneri üretir, avukat kabul eder.\n',
    '',
  ],
  ['- submit_outline: yalnız dilekçe modunda.\n', ''],
  [
    'Araç adlarını (search_decisions, calculate_deadline vb.) ve iç etiketleri kullanıcıya yazma; "aramayı yaptım", "süreyi hesaplayabilirim" de.',
    'Araç adlarını (search_decisions vb.) ve iç etiketleri kullanıcıya yazma; "aramayı yaptım", "maddeyi getirdim" de.',
  ],
  [
    ' create_document veya edit_document etkin değilse belgeyi bu blokla ver.',
    ' Belgeyi her zaman bu blokla ver.',
  ],
];

function derive(base: string): string {
  let out = base;
  for (const [from, to] of REPLACEMENTS) {
    const at = out.indexOf(from);
    if (at === -1 || out.indexOf(from, at + 1) !== -1) {
      throw new Error(`chat.core.personal: çapa bulunamadı veya birden çok: ${from.slice(0, 60)}`);
    }
    out = out.slice(0, at) + to + out.slice(at + from.length);
  }
  return out;
}

export const text = derive(core);
