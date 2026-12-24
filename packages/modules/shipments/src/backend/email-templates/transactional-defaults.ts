// Default subject + content for the shipment_created transactional email
// (feature 047). Simple layout via shared header/footer embeds.

import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';

const LANGS = ['en-US', 'pl-PL'];

export const SHIPMENT_CREATED_DEFAULT = {
  defaultSubject: {
    'en-US': 'A shipment for your order {{var order.businessId}} has been prepared',
    'pl-PL': 'Przygotowano przesyłkę do zamówienia {{var order.businessId}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'shipment',
        heading: 'Your shipment has been prepared',
        text: 'We have prepared a shipment for your order {{var order.businessId}}.',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'shipment',
        heading: 'Przesyłka przygotowana',
        text: 'Przygotowaliśmy przesyłkę do Twojego zamówienia {{var order.businessId}}.',
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};
