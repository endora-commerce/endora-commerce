import { formatMoment, type DocumentBlockRenderer, type QuoteRequestDocumentData } from '@endora-commerce/contracts';
import { quoteDocumentTexts, type QuoteDocumentTexts } from '../../../document/texts.js';

/**
 * What the document type prepares once per render (issue #2582): the PDF's own
 * texts in the document's language, read from this module's bundle.
 */
export interface QuoteDocumentPrepared {
  readonly texts: QuoteDocumentTexts;
}

/** A block of the *Quote request* document — it reads only the quote's document data and the prepared texts. */
export type QuoteBlockRenderer = DocumentBlockRenderer<QuoteRequestDocumentData, QuoteDocumentPrepared | undefined>;

/** The prepared texts, or the built-in table's for a render nothing prepared. */
export function quoteTextsOf(prepared: QuoteDocumentPrepared | undefined, language: string): QuoteDocumentTexts {
  return prepared?.texts ?? quoteDocumentTexts(language);
}

/** A date of the quote in the PDF's language and its channel's time zone, or `''` when it has none. */
export function formatQuoteDate(iso: string | null, language: string, timeZone: string): string {
  return formatMoment(iso, language, timeZone, { dateStyle: 'long' });
}
