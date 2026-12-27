import type { ComparisonDocumentData, DocumentBlockRenderer } from '@endora-commerce/contracts';

/** What `prepareRender` computes once per comparison PDF: the images and the price words. */
export interface ComparisonPrepared {
  /** Product id → inlined image. */
  readonly images: ReadonlyMap<string, string>;
  /** The word printed beside a price, from this module's bundle in the document's language. */
  readonly priceWords: Readonly<Record<'net' | 'gross', string>>;
}

export type ComparisonBlockRenderer = DocumentBlockRenderer<ComparisonDocumentData, ComparisonPrepared>;
