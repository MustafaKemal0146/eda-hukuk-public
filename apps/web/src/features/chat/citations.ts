// `[K#]` etiket işleme @eda/legal/citation-tags paketine taşındı: kişisel uygulama da aynı kuralları
// kullanır (tek doğruluk kaynağı). Bu modül yalnız sohbet özelliğinin yerel içe aktarımlarını korur.
export {
  CITE_TAG,
  type CitationSegment,
  type CopySource,
  citedRefs,
  hideToolNames,
  protectPartialCitation,
  refsFromProps,
  rehypeCitations,
  serializeForCopy,
  splitCitations,
} from '@eda/legal/citation-tags';
