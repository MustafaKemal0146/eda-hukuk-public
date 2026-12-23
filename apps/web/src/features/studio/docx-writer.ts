// Tarayıcıda DOCX indirme. Yazıcının kendisi `@eda/editor/office` içindedir (kişisel uygulama da kullanır).

import { type Block, buildDocxBytes, DOCX_MIME } from '@eda/editor/office';
import { DEFAULT_DOC_LAYOUT, type DocLayout } from '@eda/editor/schema';

export { buildDocxBytes, crc32, DOCX_MIME, zipStore } from '@eda/editor/office';

export function downloadDocx(
  title: string,
  blocks: readonly Block[],
  fileName: string,
  layout: DocLayout = DEFAULT_DOC_LAYOUT,
): void {
  const bytes = buildDocxBytes(title, blocks, layout);
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: DOCX_MIME }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${fileName}.docx`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
