import { defineUrlErrors } from '../url-errors';

/**
 * What `/orders/:id?error=<code>` says (issue #745) — the order page's actions
 * (comment, order again, order again as a quote request, cancel, pay again)
 * and the checkout failure page's pay-again, which lands here. **A code
 * travels, never a sentence** — see `lib/url-errors.ts`.
 */
export const ORDER_ERRORS = defineUrlErrors({
  api: {
    ORDER_NOT_CANCELLABLE: 'account.order.error.ORDER_NOT_CANCELLABLE',
    ORDER_COMMENTS_CLOSED: 'account.order.error.ORDER_COMMENTS_CLOSED',
    // Issue #3558 — every line of the order needs a variant to be chosen again.
    PRODUCT_VARIANT_REQUIRED: 'account.order.error.variantsToChoose',
    PRODUCT_VARIANT_NOT_FOUND: 'account.order.error.variantsToChoose',
    ORDER_CLONE_NO_LINES: 'account.order.error.ORDER_CLONE_NO_LINES',
    PAYMENT_NOT_DUE: 'account.order.error.PAYMENT_NOT_DUE',
    PAYMENT_ORDER_CLOSED: 'account.order.error.PAYMENT_ORDER_CLOSED',
    // Issue #3757 — a return lowered what is left to pay.
    PAYMENT_AMOUNT_LOWERED: 'account.order.error.PAYMENT_AMOUNT_LOWERED',
    PAYMENT_AMOUNT_CHANGED: 'account.order.error.PAYMENT_AMOUNT_CHANGED',
    PAYMENT_ADAPTER_UNAVAILABLE: 'account.order.error.PAYMENT_ADAPTER_UNAVAILABLE',
    // Issue #630 — the payment's own state, which pay-again reaches past its order-level gates
    // when the latest attempt changed after they read the order.
    PAYMENT_ALREADY_PAID: 'account.order.error.PAYMENT_ALREADY_PAID',
    PAYMENT_REFUNDED: 'account.order.error.PAYMENT_REFUNDED',
    PAYMENT_SETTLED_OUT_OF_BAND: 'account.order.error.PAYMENT_SETTLED_OUT_OF_BAND',
    ORGANIZATION_PERMISSION_REQUIRED: 'commerce.error.ORGANIZATION_PERMISSION_REQUIRED',
  },
  own: {
    COMMENT_FAILED: 'account.order.comments.failed',
    REORDER_FAILED: 'account.order.reorderFailed',
    REORDER_TO_QUOTE_FAILED: 'account.order.reorderToQuoteFailed',
    CANCEL_FAILED: 'order.cancel.failed',
    PAYMENT_RETRY_FAILED: 'order.payment.retry.failed',
    PAYMENT_RETRY_IN_PROGRESS: 'order.payment.retry.inProgress',
    FAILED: 'account.order.error.FAILED',
  },
  generic: 'FAILED',
});

/** Where a pay-again that opened no gateway page lands: the order, saying why. */
export function paymentRetryRefusedHref(orderId: string, opened: boolean): string {
  return `/orders/${orderId}?error=${opened ? 'PAYMENT_RETRY_FAILED' : 'PAYMENT_RETRY_IN_PROGRESS'}`;
}
