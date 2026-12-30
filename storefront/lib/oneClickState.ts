/**
 * Result state for the PDP one-click buy server action (`useActionState`).
 *
 * Success never returns here — the action redirects to the gateway or the order
 * page. A refusal returns `{ status: 'error', message }` so the buyer stays on
 * the product page (issue #2626), the same pattern as {@link AddToCartResult}.
 */
export type OneClickResult = { status: 'idle' } | { status: 'error'; message: string };

/** What the buy row shows: the order one press of the one-click button would place. */
export interface OneClickPurchase {
  productId: string;
  variantId?: string | undefined;
  packagingUnitId?: string | undefined;
  /** In units of `packagingUnitId` when set, in pieces otherwise. */
  quantity: number;
}

/** Issue #3892 — what that order would cost now, all gross. */
export interface OneClickTotal {
  goods: number;
  discount: number;
  delivery: number;
  paymentSurcharge: number;
  total: number;
  currency: string;
}

/** The total, or the error code the order would be refused with; `null` when nothing is known. */
export type OneClickTotalAnswer = { total: OneClickTotal } | { total: null; refusal: string | null };

export const ONE_CLICK_IDLE: OneClickResult = { status: 'idle' };
