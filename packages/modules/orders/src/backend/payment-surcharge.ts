import { roundHalfUp } from '@endora-commerce/contracts';

/**
 * The payment surcharge an order's total includes: the method's additional price
 * as placement stored it, 0 on an order placed before it was stored.
 */
export function paymentSurchargeOf(order: {
  paymentMethodSnapshot?: { additionalPrice?: number | string | undefined } | null | undefined;
}): number {
  return Number(roundHalfUp(order.paymentMethodSnapshot?.additionalPrice ?? 0));
}
