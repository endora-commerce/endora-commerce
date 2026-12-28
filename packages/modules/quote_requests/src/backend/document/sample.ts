import type { QuoteRequestDocumentData } from '@endora-commerce/contracts';
import { quoteDocumentTexts, type QuoteDocumentTexts } from '../../document/texts.js';

/**
 * The fictitious quote the template editor draws over and the preview prints
 * (`contracts/quote-request-document.md` §1): fully priced, five lines — two
 * discounted, one in a packaging unit, one with a note — an organisation with
 * an address, a customer, a representative, two details and a validity date —
 * and two line groups with one line in none (feature 159). Names are invented;
 * product names are kept language-neutral, group names are in the language.
 * `texts` are the sample's words in that language — the document type reads
 * them from this module's bundle (issue #2582); absent, the built-in table's.
 */
const SAMPLE_GROUP_FASTENERS = '00000000-0000-4000-8000-000000000301';
const SAMPLE_GROUP_MOUNTING = '00000000-0000-4000-8000-000000000302';

export function sampleQuoteRequestData(
  language: string,
  texts: QuoteDocumentTexts['sample'] = quoteDocumentTexts(language).sample,
): QuoteRequestDocumentData {
  return {
    generatedAt: '2026-10-17T10:00:00.000Z',
    quote: {
      id: '00000000-0000-4000-8000-000000000153',
      businessId: 'QR-000153',
      status: 'Approved',
      revisionNumber: 2,
      issuedAt: '2026-10-16T13:30:00.000Z',
      createdAt: '2026-10-10T09:00:00.000Z',
      submittedAt: '2026-10-10T09:05:00.000Z',
      approvedAt: '2026-10-16T14:00:00.000Z',
      expiresAt: '2026-11-16T12:00:00.000Z',
      headerNote: texts.headerNote,
      taxRate: 0.23,
      currency: 'PLN',
    },
    channel: { id: '00000000-0000-4000-8000-0000000000c1', name: texts.channelName },
    buyer: {
      organizationName: 'Example Industries',
      legalName: 'Example Industries Ltd.',
      taxId: 'PL1234567890',
      address: { line1: '12 Sample Street', line2: null, postalCode: '00-001', city: 'Warsaw', country: 'PL' },
      customerName: 'Anna Example',
      customerEmail: 'anna@example.com',
    },
    // `specs/199-quote-request-parties/` T035 — a head office pays for the branch.
    payer: {
      organizationName: 'Example Holding S.A.',
      taxId: 'PL9876543210',
      address: { line1: '1 Head Office Square', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' },
      sameAsBuyer: false,
    },
    salesRep: { name: 'Jan Sample', email: 'jan.sample@example.com' },
    details: [
      { label: texts.orderNumberLabel, value: 'PO-2026-117' },
      { label: texts.siteLabel, value: texts.siteValue },
    ],
    // Feature 159 (FR-044) — two groups and one line in none, so the editor
    // and the preview show sections.
    groups: [
      { id: SAMPLE_GROUP_FASTENERS, name: texts.groupFasteners, position: 0 },
      { id: SAMPLE_GROUP_MOUNTING, name: texts.groupMounting, position: 1 },
    ],
    // Spec 208 — one separator, so the editor and the preview show a divider row.
    separators: [
      { id: '00000000-0000-4000-8000-000000000401', title: texts.separator, groupId: SAMPLE_GROUP_FASTENERS, lineIndex: 2, ordinal: 0 },
    ],
    lines: [
      line(1, 'Hex bolt M8×40', 'HB-M8-40', 500, 0.42, 0.5, {
        lineDescription: texts.lineDescription,
        groupId: SAMPLE_GROUP_FASTENERS,
        position: 0,
      }),
      line(2, 'Hex nut M8', 'HN-M8', 500, 0.12, 0.12, { groupId: SAMPLE_GROUP_FASTENERS, position: 1 }),
      line(3, 'Washer 8.4 mm', 'W-84', 1200, 0.05, 0.06, {
        packagingUnitName: texts.packaging,
        packagingUnitBaseQuantity: 100,
        groupId: SAMPLE_GROUP_FASTENERS,
        position: 2,
      }),
      line(4, 'Threaded rod M8, 1 m', 'TR-M8-1000', 40, 3.9, 3.9, {
        lineNote: texts.lineNote,
        groupId: SAMPLE_GROUP_MOUNTING,
        position: 0,
      }),
      line(5, 'Anchor 10×80', 'AN-10-80', 200, 1.15, 1.15, { position: 0 }),
    ],
  };
}

function line(
  n: number,
  productName: string,
  sku: string,
  quantity: number,
  agreed: number,
  list: number,
  over: Partial<QuoteRequestDocumentData['lines'][number]> = {},
): QuoteRequestDocumentData['lines'][number] {
  return {
    id: `00000000-0000-4000-8000-00000000010${n}`,
    productId: `00000000-0000-4000-8000-00000000020${n}`,
    productName,
    variantLabel: null,
    sku,
    quantity,
    packagingUnitName: null,
    packagingUnitBaseQuantity: null,
    agreedUnitPrice: agreed,
    proposedUnitPrice: null,
    referenceUnitPrice: list,
    referenceCurrency: 'PLN',
    lineCurrency: 'PLN',
    lineNote: null,
    lineDescription: null,
    attributes: {},
    groupId: null,
    position: n - 1,
    // Issue #1904 — an invented page, so a column printed as a link shows one.
    productUrl: `https://shop.example.com/p/${sku.toLowerCase()}`,
    ...over,
  };
}
