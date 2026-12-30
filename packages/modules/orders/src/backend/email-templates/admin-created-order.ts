import type { EmailMailerSendInput } from '@endora-commerce/contracts';

/**
 * Feature 038 (US3) — email to the customer when a sales rep / admin created
 * an order for them (e.g. built together on a call, or a preferential order).
 * It says who placed it, and links to it; what is due, and how it is paid, is the
 * confirmation's and the order page's to say (issue #3838).
 */
export function buildAdminCreatedOrderEmail(params: {
  to: string;
  businessId: string;
  orderId: string;
  /** The order's page; `''` when its address could not be read. */
  url: string;
}): EmailMailerSendInput {
  return {
    messageId: `order_created_for_you:${params.orderId}`,
    to: params.to,
    subject: `An order was created for you — ${params.businessId}`,
    text: [
      `Our staff placed order ${params.businessId} for you.`,
      "You will find its lines, address and payment on the order's page.",
      ...(params.url ? [params.url] : []),
      'If something is not right, please contact us.',
    ].join('\n'),
    meta: { orderId: params.orderId, kind: 'order_created_for_you' },
  };
}
