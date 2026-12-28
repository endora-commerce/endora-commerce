/**
 * Default content of the e-mails that carry the documents of a settled return
 * (issue #3284): its corrective invoice and its debit note. Both are sent like
 * the invoice's, under `invoices.email.send_on_issue`.
 */

import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';

const DEFAULT_LANGUAGES = ['en-US', 'pl-PL'];

export const INVOICE_CORRECTION_ISSUED_DEFAULT = {
  defaultSubject: {
    'en-US': 'Corrective invoice {{var invoice.number}}',
    'pl-PL': 'Faktura korygująca {{var invoice.number}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'correction',
        heading: 'Your corrective invoice',
        text: [
          'A corrective invoice has been issued for your order.',
          '',
          'Corrective invoice number: {{var invoice.number}}',
          'Order: {{var order.businessId}}',
          'Corrected amount: {{var invoice.total}} {{var invoice.currency}}',
        ].join('\n'),
        ctaLabel: 'Go to the order',
        ctaHref: '{{var invoice.downloadUrl}}',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'correction',
        heading: 'Twoja faktura korygująca',
        text: [
          'Do Twojego zamówienia wystawiono fakturę korygującą.',
          '',
          'Numer faktury korygującej: {{var invoice.number}}',
          'Zamówienie: {{var order.businessId}}',
          'Kwota korekty: {{var invoice.total}} {{var invoice.currency}}',
        ].join('\n'),
        ctaLabel: 'Przejdź do zamówienia',
        ctaHref: '{{var invoice.downloadUrl}}',
      }),
    },
  } as Record<string, unknown>,
  languages: DEFAULT_LANGUAGES,
};

export const DEBIT_NOTE_ISSUED_DEFAULT = {
  defaultSubject: {
    'en-US': 'Debit note {{var debitNote.number}}',
    'pl-PL': 'Nota księgowa {{var debitNote.number}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'debit-note',
        heading: 'Your debit note',
        text: [
          'A debit note has been issued for your return. Its amount was already deducted from the refund, so there is nothing to pay.',
          '',
          'Debit note number: {{var debitNote.number}}',
          'Order: {{var order.businessId}}',
          'Total: {{var debitNote.total}} {{var debitNote.currency}}',
        ].join('\n'),
        ctaLabel: 'Go to the return',
        ctaHref: '{{var debitNote.downloadUrl}}',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'debit-note',
        heading: 'Twoja nota księgowa',
        text: [
          'Do Twojego zwrotu wystawiono notę księgową. Jej kwotę odliczyliśmy już od zwrotu pieniędzy, więc nie musisz nic płacić.',
          '',
          'Numer noty: {{var debitNote.number}}',
          'Zamówienie: {{var order.businessId}}',
          'Razem: {{var debitNote.total}} {{var debitNote.currency}}',
        ].join('\n'),
        ctaLabel: 'Przejdź do zwrotu',
        ctaHref: '{{var debitNote.downloadUrl}}',
      }),
    },
  } as Record<string, unknown>,
  languages: DEFAULT_LANGUAGES,
};
