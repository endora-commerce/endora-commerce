// Default subject + content for inventory transactional emails (feature 047):
// low_stock_alert + low_stock_digest (ops), availability_back_in_stock (customer).

import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';

const LANGS = ['en-US', 'pl-PL'];

export const LOW_STOCK_ALERT_DEFAULT = {
  defaultSubject: {
    'en-US': 'Low stock: {{var product.name}}',
    'pl-PL': 'Niski stan magazynowy: {{var product.name}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'low-stock',
        heading: 'Low stock alert',
        text: 'Cumulative on-hand for "{{var product.name}}" (SKU {{var product.sku}}) has crossed the low-stock threshold.\n\n  Current cumulative on-hand: {{var cumulativeOnHand}}\n  Threshold: {{var threshold}}',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'low-stock',
        heading: 'Alert niskiego stanu',
        text: 'Łączny stan magazynowy dla "{{var product.name}}" (SKU {{var product.sku}}) spadł poniżej progu niskiego stanu.\n\n  Bieżący łączny stan: {{var cumulativeOnHand}}\n  Próg: {{var threshold}}',
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

/** The simple layout with one line per listed product, and a last line for those the list leaves out. */
function lowStockDigestTree(opts: { heading: string; count: string; threshold: string; more: string }): PuckDataTree {
  const tree = simpleEmailBodyTree({ idPrefix: 'low-stock-digest', heading: opts.heading, text: opts.count });
  const content = [...(tree.content ?? [])] as { type: string; props: Record<string, unknown> }[];
  const at = content.findIndex((block) => block.type === 'transactional_emails.EmailText') + 1;
  content.splice(at, 0, {
    type: 'transactional_emails.EmailRichText',
    props: {
      id: 'low-stock-digest-list',
      html:
        '{{for product in digest.products}}' +
        `{{var product.name}} (SKU {{var product.sku}}): {{var product.cumulativeOnHand}}, ${opts.threshold} {{var product.threshold}}<br />` +
        '{{/for}}' +
        `{{if digest.moreCount}}${opts.more}{{/if}}`,
      align: 'left',
    },
  });
  return { ...tree, content };
}

/** One message per stock synchronisation or stock file, listing the products it took to their threshold (issues #2897, #3589). */
export const LOW_STOCK_DIGEST_DEFAULT = {
  defaultSubject: {
    'en-US': 'Low stock after a stock update: {{var digest.productCount}}',
    'pl-PL': 'Niskie stany po aktualizacji: {{var digest.productCount}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': lowStockDigestTree({
        heading: 'Low stock after a stock update',
        count: 'Products a stock synchronisation or a stock file took to their low-stock threshold or below it: {{var digest.productCount}}',
        threshold: 'threshold',
        more: '…and {{var digest.moreCount}} more. The Low stock screen in the admin panel lists every product.',
      }),
      'pl-PL': lowStockDigestTree({
        heading: 'Niskie stany po aktualizacji',
        count: 'Produkty, których stan spadł po synchronizacji lub imporcie stanów do progu niskiego stanu lub poniżej: {{var digest.productCount}}',
        threshold: 'próg',
        more: '…i jeszcze {{var digest.moreCount}}. Wszystkie produkty są na ekranie Niskie stany w panelu administracyjnym.',
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

export const AVAILABILITY_BACK_IN_STOCK_DEFAULT = {
  defaultSubject: {
    'en-US': 'Back in stock: {{var product.name}}',
    'pl-PL': 'Ponownie dostępny: {{var product.name}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': simpleEmailBodyTree({
        idPrefix: 'back-in-stock',
        heading: 'Back in stock',
        text: 'Good news — "{{var product.name}}" is available again.',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'back-in-stock',
        heading: 'Ponownie dostępny',
        text: 'Dobra wiadomość — "{{var product.name}}" jest ponownie dostępny.',
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};
