import {
  QUOTE_REQUEST_DOCUMENT_TYPE,
  formatDocumentValue,
  type CatalogAttributeView,
  type DocumentTypeRegistration,
  type QuoteRequestDocumentData,
} from '@endora-commerce/contracts';
import { quoteDetailsBlock } from './blocks/details.js';
import { quoteHeaderBlock } from './blocks/header.js';
import { quoteNotesBlock } from './blocks/notes.js';
import { quotePartiesBlock } from './blocks/parties.js';
import { formatQuoteDate, quoteTextsOf, type QuoteDocumentPrepared } from './blocks/types.js';
import { QUOTE_LAYOUT_TEXTS, quoteRequestBuiltInLayout, quoteRequestBuiltInLayoutIn } from './built-in-layout.js';
import { createQuoteLinesCollection, quoteSummary } from './quote-lines.js';
import { sampleQuoteRequestData } from './sample.js';
import { missingQuoteDocumentTextsIn, quoteDocumentTextsIn, type QuoteDocumentTranslate } from './texts-in.js';

/**
 * The *Quote request* document type (`specs/153-quote-request-pdf-template/`,
 * `contracts/quote-request-document.md` §1): a representative picks the
 * template per quote (`per_document`, owner decision D1); every active content
 * language may hold a layout; four quote blocks, every general-purpose block,
 * and the `lines` collection that brings the Line items table.
 */

export const QUOTE_REQUEST_BLOCK_NAMES = [
  'quote_requests.QuoteHeader',
  'quote_requests.QuoteParties',
  'quote_requests.QuoteNotes',
  'quote_requests.QuoteDetails',
] as const;

const VARIABLE_KEYS = [
  'quoteNumber',
  'validUntil',
  'revisionNumber',
  'status',
  'currency',
  'organizationName',
  'organizationTaxId',
  'customerName',
  'customerEmail',
  'salesRepName',
  'salesRepEmail',
  'channelName',
  'netTotal',
  'grossTotal',
] as const;

export interface QuoteRequestDocumentTypeDeps {
  /** The attributes shown on the product page — the catalogue's product-attribute fields. */
  readonly attributes: () => Promise<readonly CatalogAttributeView[]>;
  /**
   * Issue #2582 — this module's bundle through `_i18n`: the PDF's own texts,
   * the catalogue's names and the editor's sample in the document's language,
   * any enabled one. Absent: the built-in English/Polish table.
   */
  readonly translate?: QuoteDocumentTranslate;
}

export function createQuoteRequestDocumentType(
  deps: QuoteRequestDocumentTypeDeps,
): DocumentTypeRegistration<QuoteRequestDocumentData, QuoteDocumentPrepared | undefined> {
  return {
    code: QUOTE_REQUEST_DOCUMENT_TYPE,
    moduleId: 'quote_requests',
    labelKey: 'documentTypes.quoteRequest.label',
    descriptionKey: 'documentTypes.quoteRequest.description',
    blocks: () => [quoteHeaderBlock, quotePartiesBlock, quoteNotesBlock, quoteDetailsBlock],
    coreBlocks: 'all',
    selection: 'per_document',
    variables: VARIABLE_KEYS.map((key) => ({ key, labelKey: `documentTypes.quoteRequest.variables.${key}` })),
    // Issue #2582 — the texts the blocks and the status print, read once per
    // render at the quote's own channel, so they do not depend on who asks.
    async prepareRender(data, input) {
      return { texts: await quoteDocumentTextsIn(deps.translate, input.language, { channel: data.channel?.id ?? null }) };
    },
    resolveVariables(data, context, prepared) {
      const language = context.language;
      const summary = quoteSummary(data);
      return {
        quoteNumber: data.quote.businessId,
        validUntil: formatQuoteDate(data.quote.expiresAt, language, context.timeZone) || null,
        revisionNumber: data.quote.revisionNumber > 0 ? String(data.quote.revisionNumber) : null,
        status: quoteTextsOf(prepared, language).status[data.quote.status] ?? data.quote.status,
        currency: data.quote.currency,
        organizationName: data.buyer.organizationName,
        organizationTaxId: data.buyer.taxId,
        customerName: data.buyer.customerName,
        customerEmail: data.buyer.customerEmail,
        salesRepName: data.salesRep?.name ?? null,
        salesRepEmail: data.salesRep?.email ?? null,
        channelName: data.channel?.name ?? null,
        netTotal: formatDocumentValue(summary['netTotal'], { decimals: 2 }, language) || null,
        grossTotal: formatDocumentValue(summary['grossTotal'], { decimals: 2 }, language) || null,
      };
    },
    defaultContent: quoteRequestBuiltInLayout,
    async builtInContentIn(language, { salesChannelId }) {
      if ((await missingQuoteDocumentTextsIn(deps.translate, language, QUOTE_LAYOUT_TEXTS, salesChannelId)) > 0) return null;
      return quoteRequestBuiltInLayoutIn(language, await quoteDocumentTextsIn(deps.translate, language, { channel: salesChannelId }));
    },
    missingBuiltInTextsIn: (language, { salesChannelId }) =>
      missingQuoteDocumentTextsIn(deps.translate, language, QUOTE_LAYOUT_TEXTS, salesChannelId),
    pageDefaults: {
      pageSize: 'A4',
      orientation: 'portrait',
      marginTop: 40,
      marginRight: 32,
      marginBottom: 40,
      marginLeft: 32,
      baseFontSize: 9,
      showPageNumbers: true,
    },
    async sampleData(language) {
      return sampleQuoteRequestData(language, (await quoteDocumentTextsIn(deps.translate, language)).sample);
    },
    collections: [
      createQuoteLinesCollection({ attributes: deps.attributes, ...(deps.translate ? { translate: deps.translate } : {}) }),
    ],
  };
}
