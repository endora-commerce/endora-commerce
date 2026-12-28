/**
 * Default content for the `proforma_issued` transactional email (issue #3459): a proforma is a
 * request for payment and never an invoice, so it does not use the invoice's template.
 */

import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';

export const PROFORMA_ISSUED_DEFAULT = {
  defaultSubject: {
    'en-US': 'Proforma {{var proforma.number}} for order {{var order.businessId}}',
    'pl-PL': 'Proforma {{var proforma.number}} do zamówienia {{var order.businessId}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'proforma',
        heading: 'Your proforma',
        text: [
          'Please pay for your order. The payment details are on the proforma.',
          '',
          'Proforma number: {{var proforma.number}}',
          'Order: {{var order.businessId}}',
          'Total: {{var proforma.total}} {{var proforma.currency}}',
          '',
          'A proforma is not a VAT invoice.',
        ].join('\n'),
        ctaLabel: 'View the order',
        ctaHref: '{{var proforma.orderUrl}}',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'proforma',
        heading: 'Twoja faktura proforma',
        text: [
          'Prosimy o opłacenie zamówienia. Dane do płatności są na fakturze proforma.',
          '',
          'Numer proformy: {{var proforma.number}}',
          'Zamówienie: {{var order.businessId}}',
          'Razem: {{var proforma.total}} {{var proforma.currency}}',
          '',
          'Faktura proforma nie jest fakturą VAT.',
        ].join('\n'),
        ctaLabel: 'Zobacz zamówienie',
        ctaHref: '{{var proforma.orderUrl}}',
      }),
    },
  } as Record<string, unknown>,
  languages: ['en-US', 'pl-PL'],
};
