/**
 * The English texts a new invoice block was given until issue #2556: every
 * released editor up to 0.117.0 stored exactly these. A new block leaves the
 * fields empty, which prints the invoice's own label in each of its languages.
 *
 * Read from the block defaults of every release tag, 0.100.0 to 0.117.0, where
 * they never changed. They are frozen here: a stored template holds the text of
 * its day, so this list must not follow a later change of the translations.
 */
export const FORMER_ENGLISH_DEFAULTS = {
  'invoices.InvoiceHeader': {
    labelIssuedAt: 'Issue date',
    labelSaleDate: 'Sale date',
    labelPaymentDue: 'Payment due',
    labelPaymentMethod: 'Payment method',
  },
  'invoices.InvoiceParties': {
    sellerLabel: 'Seller',
    buyerLabel: 'Buyer',
  },
  'invoices.InvoiceVatSummary': {
    totalLabel: 'Total',
  },
  'invoices.InvoiceTotals': {
    labelPaid: 'Paid',
    labelAmountDue: 'Amount due',
    labelGross: 'Total',
    labelInWords: 'In words',
  },
  'invoices.InvoiceFooter': {
    text: 'Thank you for your business.\n{{var seller.legalName}} · Tax ID {{var seller.taxId}}',
  },
} as const satisfies Readonly<Record<string, Readonly<Record<string, string>>>>;
