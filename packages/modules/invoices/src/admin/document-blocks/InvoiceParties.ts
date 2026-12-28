import type { DocumentBlockEditorConfig } from '@endora-commerce/page-builder-core/contributions';
import { FORMER_ENGLISH_DEFAULTS } from '../templates/former-label-defaults.js';
import { invoicePuckConfig } from '../templates/invoice-puck-config.js';

/** `invoices.InvoiceParties`'s canvas renderer in the document-template editor (`specs/152-compare-pdf-template/`). */
const config: DocumentBlockEditorConfig = {
  ...(invoicePuckConfig.components?.['invoices.InvoiceParties'] as unknown as DocumentBlockEditorConfig),
  formerEnglishDefaults: FORMER_ENGLISH_DEFAULTS['invoices.InvoiceParties'],
};
export default config;
