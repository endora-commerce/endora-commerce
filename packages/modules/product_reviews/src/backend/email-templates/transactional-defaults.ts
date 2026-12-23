import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';

/**
 * The default subject and body of the review request (`specs/215-product-reviews/` FR-061), in the two
 * languages the platform ships. An operator rewords them per channel and language.
 *
 * Every address is printed as well as linked: the text part of an e-mail keeps a rich-text block's
 * words and drops its links, and a recipient who reads that part must be able to withdraw too.
 */

export const REVIEW_REQUEST_EMAIL_CODE = 'product_review_request';

const PRODUCTS =
  '{{for product in products}}' +
  '{{var product.name}}<br /><a href="{{var product.url}}">{{var product.url}}</a><br /><br />' +
  '{{/for}}';

/** The simple layout, with the product list and the withdrawal link after its text. */
function requestTree(copy: { heading: string; text: string; reason: string; withdraw: string }): PuckDataTree {
  const tree = simpleEmailBodyTree({ idPrefix: 'product-review-request', heading: copy.heading, text: copy.text });
  const content = [...(tree.content ?? [])] as { type: string; props: Record<string, unknown> }[];
  const at = content.findIndex((block) => block.type === 'transactional_emails.EmailText') + 1;
  const richText = (id: string, html: string) => ({
    type: 'transactional_emails.EmailRichText',
    props: { id: `product-review-request-${id}`, html, align: 'left' },
  });
  content.splice(
    at,
    0,
    richText('products', PRODUCTS),
    richText(
      'withdrawal',
      `${copy.reason}<br />${copy.withdraw} <a href="{{var withdrawalUrl}}">{{var withdrawalUrl}}</a>`,
    ),
  );
  return { ...tree, content };
}

export const REVIEW_REQUEST_EMAIL_DEFAULT = {
  defaultSubject: {
    'en-US': 'What do you think of the products from your order {{var order.businessId}}?',
    'pl-PL': 'Jak oceniasz produkty z zamówienia {{var order.businessId}}?',
  } as Record<string, string>,
  defaultContent: {
    schema_version: 1,
    languages: {
      'en-US': requestTree({
        heading: 'What do you think of your purchase?',
        text:
          '{{if customer.firstName}}Hello {{var customer.firstName}}. {{/if}}' +
          'Rate the products from your order {{var order.businessId}}. Every honest opinion, good or bad, helps other customers choose.',
        reason: 'You receive this e-mail because you agreed to be asked to review the products you order.',
        withdraw: 'To withdraw this consent, open:',
      }),
      'pl-PL': requestTree({
        heading: 'Jak oceniasz swój zakup?',
        text:
          '{{if customer.firstName}}Dzień dobry, {{var customer.firstName}}. {{/if}}' +
          'Oceń produkty z zamówienia {{var order.businessId}}. Każda szczera opinia, dobra czy zła, pomaga innym klientom w wyborze.',
        reason: 'Dostajesz ten e-mail, bo zgadzasz się na prośby o opinię o zamówionych produktach.',
        withdraw: 'Aby wycofać tę zgodę, otwórz:',
      }),
    },
  },
};
