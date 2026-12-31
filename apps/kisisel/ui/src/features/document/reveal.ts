// Kontrol ekranındaki maddeyi editörde bulup seçmek: aranacak metin paragrafların düz metninde, boşluk
// farkları yok sayılarak bulunur. Saf parça (`locateInTexts`) testlidir; editöre uygulama `revealText`.
import type { Editor } from '@tiptap/react';

const NEEDLE_MAX = 60;

/** Kısaltılmış madde metninden arama dizesi: sondaki "…" atılır, boşluk tekleşir, ilk 60 karakter. */
export function needleOf(shown: string): string {
  return shown.replace(/…$/u, '').replace(/\s+/g, ' ').trim().slice(0, NEEDLE_MAX).trim();
}

/** Boşlukları tekleştirilmiş metin ve her karakterin özgün konumu. */
function collapse(text: string): { flat: string; at: number[] } {
  let flat = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    const space = /\s/.test(ch);
    if (space && flat.endsWith(' ')) continue;
    flat += space ? ' ' : ch;
    at.push(i);
  }
  return { flat, at };
}

/** İlk eşleşme: hangi paragraf, paragraf içinde [başlangıç, bitiş). */
export function locateInTexts(
  texts: readonly string[],
  shown: string,
): { block: number; start: number; end: number } | null {
  const needle = needleOf(shown);
  if (needle === '') return null;
  for (let b = 0; b < texts.length; b += 1) {
    const { flat, at } = collapse(texts[b] ?? '');
    const i = flat.indexOf(needle);
    if (i === -1) continue;
    const start = at[i] ?? 0;
    const end = (at[i + needle.length - 1] ?? start) + 1;
    return { block: b, start, end };
  }
  return null;
}

/** Editörde metni seçip görünür yapar; bulunamazsa false. */
export function revealText(editor: Editor, shown: string): boolean {
  // Her metin bloğu için düz metin ve karakter → belge konumu eşlemi.
  const blocks: { text: string; pos: number[] }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = '';
    const map: number[] = [];
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        for (let i = 0; i < child.text.length; i += 1) {
          text += child.text[i];
          map.push(pos + 1 + offset + i);
        }
      } else {
        text += ' ';
        map.push(pos + 1 + offset);
      }
    });
    blocks.push({ text, pos: map });
    return false;
  });
  const hit = locateInTexts(
    blocks.map((b) => b.text),
    shown,
  );
  if (!hit) return false;
  const map = blocks[hit.block]?.pos ?? [];
  const from = map[hit.start];
  const last = map[hit.end - 1];
  if (from === undefined || last === undefined) return false;
  editor
    .chain()
    .focus()
    .setTextSelection({ from, to: last + 1 })
    .scrollIntoView()
    .run();
  return true;
}
