import type { DocumentBlockEditorConfig } from '@endora-commerce/page-builder-core/contributions';
import { FORMER_ENGLISH_DEFAULTS } from '../templates/former-label-defaults.js';
import { invoicePuckConfig } from '../templates/invoice-puck-config.js';

/** `invoices.InvoiceVatSummary`'s canvas renderer in the document-template editor (`specs/152-compare-pdf-template/`). */
const config: DocumentBlockEditorConfig = {
  ...(invoicePuckConfig.components?.['invoices.InvoiceVatSummary'] as unknown as DocumentBlockEditorConfig),
  formerEnglishDefaults: FORMER_ENGLISH_DEFAULTS['invoices.InvoiceVatSummary'],
};
export default config;
