// Default subject + content for inventory transactional emails (feature 047):
// low_stock_alert + low_stock_digest + stock_sync_variants (ops), availability_back_in_stock (customer).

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
        text:
          '{{if warehouses}}The stock of "{{var product.name}}" (SKU {{var product.sku}}) has reached the low-stock threshold in these warehouses:\n' +
          '{{for warehouse in warehouses}}\n  {{var warehouse.name}}: {{var warehouse.onHand}}, threshold {{var warehouse.threshold}}{{/for}}\n\n' +
          'In all warehouses together: {{var cumulativeOnHand}}{{else}}' +
          'Cumulative on-hand for "{{var product.name}}" (SKU {{var product.sku}}) has crossed the low-stock threshold.\n\n  Current cumulative on-hand: {{var cumulativeOnHand}}\n  Threshold: {{var threshold}}{{/if}}',
      }),
      'pl-PL': simpleEmailBodyTree({
        idPrefix: 'low-stock',
        heading: 'Alert niskiego stanu',
        text:
          '{{if warehouses}}Stan produktu „{{var product.name}}” (SKU {{var product.sku}}) spadł do progu niskiego stanu w tych magazynach:\n' +
          '{{for warehouse in warehouses}}\n  {{var warehouse.name}}: {{var warehouse.onHand}}, próg {{var warehouse.threshold}}{{/for}}\n\n' +
          'Razem we wszystkich magazynach: {{var cumulativeOnHand}}{{else}}' +
          'Łączny stan magazynowy produktu „{{var product.name}}” (SKU {{var product.sku}}) spadł do progu niskiego stanu.\n\n  Bieżący łączny stan: {{var cumulativeOnHand}}\n  Próg: {{var threshold}}{{/if}}',
      }),
    },
  } as Record<string, unknown>,
  languages: LANGS,
};

/** The simple layout with `html` after its text. */
function treeWithList(opts: { idPrefix: string; heading: string; text: string; html: string }): PuckDataTree {
  const tree = simpleEmailBodyTree({ idPrefix: opts.idPrefix, heading: opts.heading, text: opts.text });
  const content = [...(tree.content ?? [])] as { type: string; props: Record<string, unknown> }[];
  const at = content.findIndex((block) => block.type === 'transactional_emails.EmailText') + 1;
  content.splice(at, 0, {
    type: 'transactional_emails.EmailRichText',
    props: {
      id: `${opts.idPrefix}-list`,
      html: opts.html,
      align: 'left',
    },
  });
  return { ...tree, content };
}

/** One line per listed product, and a last line for those the list leaves out. */
function lowStockDigestTree(opts: { heading: string; count: string; threshold: string; more: string }): PuckDataTree {
  return treeWithList({
    idPrefix: 'low-stock-digest',
    heading: opts.heading,
    text: opts.count,
    html:
      '{{for product in digest.products}}' +
      '{{var product.name}} (SKU {{var product.sku}}){{if product.warehouses}}<br />' +
      `{{for warehouse in product.warehouses}}– {{var warehouse.name}}: {{var warehouse.onHand}}, ${opts.threshold} {{var warehouse.threshold}}<br />{{/for}}` +
      `{{else}}: {{var product.cumulativeOnHand}}, ${opts.threshold} {{var product.threshold}}<br />{{/if}}` +
      '{{/for}}' +
      `{{if digest.moreCount}}${opts.more}{{/if}}`,
  });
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

/** One line for each thing a synchronisation says about variants, left out when it says nothing. */
function stockSyncVariantsTree(opts: { heading: string; text: string; lines: Record<string, string> }): PuckDataTree {
  return treeWithList({
    idPrefix: 'stock-sync-variants',
    heading: opts.heading,
    text: opts.text,
    html: Object.entries(opts.lines)
      .map(([key, line]) => `{{if sync.${key}}}${line}: {{var sync.${key}}}<br />{{/if}}`)
      .join(''),
  });
}

/** What a stock synchronisation did with the stock of variants, or could not use (issue #3558). */
export const STOCK_SYNC_VARIANTS_DEFAULT = {
  defaultSubject: {
    'en-US': 'Stock of variants after a synchronisation: {{var sync.warehouse}}',
    'pl-PL': 'Stany wariantów po synchronizacji: {{var sync.warehouse}}',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': stockSyncVariantsTree({
        heading: 'Stock of variants after a synchronisation',
        text: 'A stock synchronisation of the warehouse {{var sync.warehouse}} named products with variants that need your attention. The Inventory screen in the admin panel shows the last synchronisation.',
        lines: {
          stockLeftElsewhere: 'Stock still shared, because another warehouse has stock of the product. Set to the quantity sent for the product, or else to the sum of its variants',
          partialProducts: 'Stock still shared, because a variant of the product was missing. Set to the quantity sent for the product, or else to the sum of its variants',
          ignoredProductQuantities: 'Quantity not used, because it was sent for the product and each of its variants has its own stock',
          variantsNotInRun: 'Variants that were missing and were set to 0',
          switchedToPerVariant: 'Each variant has its own stock from now on, in every warehouse',
        },
      }),
      'pl-PL': stockSyncVariantsTree({
        heading: 'Stany wariantów po synchronizacji',
        text: 'Synchronizacja stanów magazynu {{var sync.warehouse}} wymieniła produkty z wariantami, które wymagają uwagi. Ostatnia synchronizacja jest widoczna na ekranie Magazyn w panelu administracyjnym.',
        lines: {
          stockLeftElsewhere: 'Stan nadal wspólny, bo produkt ma go też w innym magazynie. Ustawiono ilość wysłaną dla produktu, a gdy jej nie było, sumę wariantów',
          partialProducts: 'Stan nadal wspólny, bo brakowało któregoś wariantu produktu. Ustawiono ilość wysłaną dla produktu, a gdy jej nie było, sumę wariantów',
          ignoredProductQuantities: 'Stan pominięty, bo podano go dla produktu, a każdy jego wariant ma własny',
          variantsNotInRun: 'Warianty, których brakowało, dostały stan 0',
          switchedToPerVariant: 'Każdy wariant ma od teraz własny stan, w każdym magazynie',
        },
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
