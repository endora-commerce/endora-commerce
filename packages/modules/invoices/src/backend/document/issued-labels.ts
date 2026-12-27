import type { TranslationLanguage } from '@endora-commerce/contracts';
import { invoicesProseTable, type InvoicesTranslate } from '../invoices-prose.js';
import { INVOICE_PDF_LABEL_KEYS, type InvoicePdfLabels } from '../pdf-components/sections.js';

/** Issue #2556 — the labels an invoice was issued with, in its first and its second language. */
export interface StoredInvoiceLabels {
  readonly primary: Readonly<Record<string, string>>;
  /** `null` on a document in one language. */
  readonly secondary: Readonly<Record<string, string>> | null;
}

/** Every label the PDF can print, read now, for a document that is being issued. */
export async function labelsAtIssue(
  translate: InvoicesTranslate | undefined,
  languages: { readonly primary: TranslationLanguage; readonly secondary: TranslationLanguage | null },
): Promise<StoredInvoiceLabels> {
  const read = (language: TranslationLanguage) => invoicesProseTable(translate, INVOICE_PDF_LABEL_KEYS, language);
  return {
    primary: await read(languages.primary),
    secondary: languages.secondary === null ? null : await read(languages.secondary),
  };
}

/**
 * The labels to print. A stored one always wins; `live` is read only for a label the document does
 * not store: every one when it stores none, and one that a later version of the PDF added.
 */
export async function printedLabels(
  stored: Readonly<Record<string, string>> | null | undefined,
  live: () => Promise<InvoicePdfLabels>,
): Promise<InvoicePdfLabels> {
  if (stored && INVOICE_PDF_LABEL_KEYS.every((key) => typeof stored[key] === 'string')) {
    return stored as InvoicePdfLabels;
  }
  return { ...(await live()), ...stored };
}
