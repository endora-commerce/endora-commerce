import type { TranslateOptions, TranslationLanguage } from '@endora-commerce/contracts';
import {
  fillPlaceholders,
  invoicesProse,
  invoicesProseTable,
  type InvoicesProseKey,
  type InvoicesTranslate,
  type ProseParams,
} from '../invoices-prose.js';
import { INVOICE_PDF_LABEL_KEYS, type InvoicePdfLabels } from '../pdf-components/sections.js';

/** Issue #2556 — the labels a document was issued with, in its first and its second language. */
export interface StoredInvoiceLabels {
  readonly primary: Readonly<Record<string, string>>;
  /** `null` on a document in one language. */
  readonly secondary: Readonly<Record<string, string>> | null;
}

/** Every label the PDF can print, an invoice's unless `keys` names others, read now for a document that is being issued. */
export async function labelsAtIssue(
  translate: InvoicesTranslate | undefined,
  languages: { readonly primary: TranslationLanguage; readonly secondary: TranslationLanguage | null },
  keys: readonly InvoicesProseKey[] = INVOICE_PDF_LABEL_KEYS,
  options?: TranslateOptions,
): Promise<StoredInvoiceLabels> {
  const read = (language: TranslationLanguage) => invoicesProseTable(translate, keys, language, options);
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

/** One label as printed: the stored one, or the live one when the document does not store it. */
export async function printedLabel(
  stored: Readonly<Record<string, string>> | null | undefined,
  translate: InvoicesTranslate | undefined,
  key: InvoicesProseKey,
  language: TranslationLanguage,
  params?: ProseParams,
  options?: TranslateOptions,
): Promise<string> {
  const label = stored?.[key];
  return typeof label === 'string' ? fillPlaceholders(label, params) : invoicesProse(translate, key, language, params, options);
}
