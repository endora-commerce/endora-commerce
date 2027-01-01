import type { DocumentTemplateContent } from '@endora-commerce/contracts';
import { QUOTE_DOCUMENT_TEXTS, type QuoteDocumentTexts } from '../../document/texts.js';
import { QUOTE_LINES_COLLECTION } from './quote-lines.js';

/**
 * The quote PDF's built-in layout (`contracts/quote-request-document.md` §5,
 * FR-024), in English and Polish: header, buyer and contact, notes, the Line
 * items table, details and the net-prices note.
 *
 * The variant, the SKU and the packaging unit stand under the product's name,
 * each when the line has it: as columns they left a long name some 80 pt (#3418).
 *
 * The table prints list price and discount % **only if a line has a
 * discount** — both columns test `discountPercent` — and the discount total
 * only when there is one. Column headers are left empty, so each prints the
 * catalogue's name in the layout's language.
 */

const column = (id: string, field: string, over: Record<string, unknown> = {}) => ({
  id,
  field,
  label: '',
  width: 'auto',
  align: 'auto',
  format: {},
  emptyText: '',
  visibleWhen: { op: 'always' },
  ...over,
});

/** Issue #3418 — a line's text under its product's name, so the name keeps the table's width. */
const underName = (field: string, texts: QuoteDocumentTexts) => ({
  field,
  label: texts.fields[field] ?? '',
  visibleWhen: { op: 'has_value' },
});

const ifDiscounted = { op: 'any_has_value', field: 'discountPercent' };

function treeFor(texts: QuoteDocumentTexts) {
  return {
    root: { props: { footerText: '{{quoteNumber}} · {{date}}', showPageNumbers: true } },
    content: [
      {
        type: 'quote_requests.QuoteHeader',
        props: {
          id: 'quote-header',
          title: texts.header.title,
          numberLabel: texts.header.number,
          issueDateLabel: texts.header.issueDate,
          validUntilLabel: texts.header.validUntil,
          revisionLabel: texts.header.revision,
        },
      },
      {
        type: 'quote_requests.QuoteParties',
        props: {
          id: 'quote-parties',
          buyerHeading: texts.parties.buyer,
          taxIdLabel: texts.parties.taxId,
          customerHeading: texts.parties.customer,
          salesRepHeading: texts.parties.salesRep,
        },
      },
      { type: 'quote_requests.QuoteNotes', props: { id: 'quote-notes', label: texts.notes } },
      {
        type: 'document_templates.ItemsTable',
        props: {
          id: 'quote-lines',
          collection: QUOTE_LINES_COLLECTION,
          columns: [
            column('position', 'row.number', { width: 22 }),
            column('product', 'productName', {
              width: 'fill',
              under: [
                underName('variant', texts),
                underName('sku', texts),
                underName('packagingUnit', texts),
              ],
            }),
            column('quantity', 'quantity'),
            column('list', 'listUnitPrice', { visibleWhen: ifDiscounted }),
            column('discount', 'discountPercent', { visibleWhen: { op: 'any_has_value' } }),
            column('price', 'unitPrice'),
            column('vat', 'vatRate'),
            column('net', 'lineNet'),
            column('gross', 'lineGross'),
          ],
          detailRow: {
            enabled: true,
            // Spec 208 — the customer's note first, then the representative's
            // labelled description (contract `document.md` §1).
            entries: [
              { field: 'lineNote', label: '', visibleWhen: { op: 'has_value' } },
              { field: 'lineDescription', label: texts.fields['lineDescription'], visibleWhen: { op: 'has_value' } },
            ],
            separator: ' · ',
            italics: true,
            fontSize: 7,
          },
          totals: [
            { field: 'discountTotal', label: '', visibleWhen: { op: 'has_value' }, emphasis: false },
            { field: 'netTotal', label: '', visibleWhen: { op: 'has_value' }, emphasis: false },
            { field: 'vatTotal', label: '', visibleWhen: { op: 'has_value' }, emphasis: false },
            { field: 'grossTotal', label: '', visibleWhen: { op: 'has_value' }, emphasis: true },
          ],
          grouping: null,
          emptyText: texts.emptyLines,
          fontSize: 8,
          headerBackground: '#f1f5f9',
          borderColor: '#cbd5e1',
          stripedRows: false,
          stripeColor: '#f8fafc',
          marginBottom: 12,
        },
      },
      { type: 'quote_requests.QuoteDetails', props: { id: 'quote-details', heading: texts.details } },
      {
        type: 'document_templates.Text',
        props: { id: 'quote-net-note', text: texts.netPricesNote, fontSize: 8, color: '#475569', italics: 'true' },
      },
    ],
  };
}

/**
 * Every text the layout below prints, by its path in {@link QuoteDocumentTexts}. A language that lacks
 * one of them leaves the quote in the delivered English, its dates and numbers included: labels in two
 * languages on one offer are worse than an offer in English (issue #2520).
 */
export const QUOTE_LAYOUT_TEXTS: readonly string[] = [
  ...['productName', 'variant', 'sku', 'packagingUnit', 'quantity', 'listUnitPrice', 'discountPercent', 'unitPrice'],
  ...['vatRate', 'lineNet', 'lineGross', 'lineDescription'],
].map((field) => `fields.${field}`).concat(
  ['discountTotal', 'netTotal', 'vatTotal', 'grossTotal'].map((total) => `totals.${total}`),
  Object.keys(QUOTE_DOCUMENT_TEXTS['en-US'].header).map((label) => `header.${label}`),
  Object.keys(QUOTE_DOCUMENT_TEXTS['en-US'].parties).map((label) => `parties.${label}`),
  ['notes', 'details', 'emptyLines', 'netPricesNote'],
);

/** A fresh envelope per call: callers may mutate what they get. */
export function quoteRequestBuiltInLayout(): DocumentTemplateContent {
  return {
    schemaVersion: 1,
    languages: { 'en-US': treeFor(QUOTE_DOCUMENT_TEXTS['en-US']), 'pl-PL': treeFor(QUOTE_DOCUMENT_TEXTS['pl-PL']) },
  } as DocumentTemplateContent;
}

/**
 * The same layout in one language, worded by `texts` — this module's bundle in that language
 * (issue #2520), so any enabled language and a wording set on the Translations screen print.
 */
export function quoteRequestBuiltInLayoutIn(language: string, texts: QuoteDocumentTexts): DocumentTemplateContent {
  return { schemaVersion: 1, languages: { [language]: treeFor(texts) } } as DocumentTemplateContent;
}
