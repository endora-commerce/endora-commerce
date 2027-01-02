import type { MessageKey } from './i18n/messages';
import { defineUrlErrors } from './url-errors';

/**
 * What the commerce pages' `?error=` / `?reason=` say (issue #745): `/cart`
 * (its own actions, and the product page's grouped, bundle and one-click
 * actions, which land there), `/checkout`, `/checkout/failure` and
 * `/quick-order`. **A code travels, never a sentence** — see
 * `lib/url-errors.ts`.
 *
 * The API codes are the ones the cart, order-placement and quick-order routes
 * answer that a buyer can act on. The backend's sentences for them carry
 * figures and names (a product, a minimum, a credit limit); a code cannot, so
 * the storefront's sentence says what went wrong without them. Every other
 * refusal reads as the failing action's own sentence.
 */
const COMMERCE_API_ERROR_KEYS = {
  CART_EMPTY: 'commerce.error.CART_EMPTY',
  CART_LINE_CAP_EXCEEDED: 'commerce.error.CART_LINE_CAP_EXCEEDED',
  CART_PRODUCT_QUOTE_ONLY: 'commerce.error.CART_PRODUCT_QUOTE_ONLY',
  CART_PRODUCT_UNPRICED: 'commerce.error.CART_PRODUCT_UNPRICED',
  CART_PRODUCT_COMPOSITE: 'commerce.error.CART_PRODUCT_COMPOSITE',
  // Issue #3558 — a configurable product without a variant, and a variant that is gone.
  PRODUCT_VARIANT_REQUIRED: 'commerce.error.PRODUCT_VARIANT_REQUIRED',
  PRODUCT_VARIANT_NOT_FOUND: 'commerce.error.PRODUCT_VARIANT_NOT_FOUND',
  QUOTE_AWAITING_SELLER: 'commerce.error.QUOTE_AWAITING_SELLER',
  CART_QUANTITY_INVALID: 'commerce.error.CART_QUANTITY_INVALID',
  LINE_QUANTITY_EXCEEDED: 'commerce.error.LINE_QUANTITY_EXCEEDED',
  CART_PRICE_CHANGED: 'commerce.error.CART_PRICE_CHANGED',
  DATABASE_BUSY: 'commerce.error.DATABASE_BUSY',
  // Issue #3526 — the cart changed while it was ordered from, was ordered from already, or is held by an order being placed.
  'VERSION_CONFLICT.cart_changed': 'commerce.error.VERSION_CONFLICT.cart_changed',
  'VERSION_CONFLICT.cart_ordered': 'commerce.error.VERSION_CONFLICT.cart_ordered',
  'VERSION_CONFLICT.cart_busy': 'commerce.error.VERSION_CONFLICT.cart_busy',
  // No turn came to place the order in time; nothing was started.
  'VERSION_CONFLICT.checkout_busy': 'commerce.error.VERSION_CONFLICT.checkout_busy',
  // Issue #3375 — the buyer was moved to another organization while the checkout was open.
  'VERSION_CONFLICT.cart_organization_changed': 'commerce.error.VERSION_CONFLICT.cart_organization_changed',
  CART_APPROVAL_NOT_REQUIRED: 'commerce.error.CART_APPROVAL_NOT_REQUIRED',
  CART_APPROVAL_ALREADY_SUBMITTED: 'commerce.error.CART_APPROVAL_ALREADY_SUBMITTED',
  PRODUCT_NOT_FOUND: 'commerce.error.PRODUCT_NOT_FOUND',
  PRODUCT_BELOW_MINIMUM_QUANTITY: 'commerce.error.PRODUCT_BELOW_MINIMUM_QUANTITY',
  PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY: 'commerce.error.PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY',
  STOCK_UNAVAILABLE: 'commerce.error.STOCK_UNAVAILABLE',
  ORDER_CART_APPROVAL_REQUIRED: 'commerce.error.ORDER_CART_APPROVAL_REQUIRED',
  'ORDER_CART_APPROVAL_REQUIRED.cart_approval_coupon_dropped':
    'commerce.error.ORDER_CART_APPROVAL_REQUIRED.cart_approval_coupon_dropped',
  'ORDER_CART_APPROVAL_REQUIRED.cart_approval_not_submitted':
    'commerce.error.ORDER_CART_APPROVAL_REQUIRED.cart_approval_not_submitted',
  'ORDER_CART_APPROVAL_REQUIRED.cart_approval_pending': 'commerce.error.ORDER_CART_APPROVAL_REQUIRED.cart_approval_pending',
  'ORDER_CART_APPROVAL_REQUIRED.cart_approval_rejected': 'commerce.error.ORDER_CART_APPROVAL_REQUIRED.cart_approval_rejected',
  ORDER_DELIVERY_METHOD_UNAVAILABLE: 'commerce.error.ORDER_DELIVERY_METHOD_UNAVAILABLE',
  ORDER_CURRENCY_MISMATCH: 'commerce.error.ORDER_CURRENCY_MISMATCH',
  'ORDER_CURRENCY_MISMATCH.payment_surcharge_currency_mismatch':
    'commerce.error.ORDER_CURRENCY_MISMATCH.payment_surcharge_currency_mismatch',
  'ORDER_DELIVERY_METHOD_UNAVAILABLE.delivery_method_not_allowed_for_organization':
    'commerce.error.ORDER_DELIVERY_METHOD_UNAVAILABLE.delivery_method_not_allowed_for_organization',
  'ORDER_DELIVERY_METHOD_UNAVAILABLE.delivery_method_not_in_sales_channel':
    'commerce.error.ORDER_DELIVERY_METHOD_UNAVAILABLE.delivery_method_not_in_sales_channel',
  ORDER_PAYMENT_METHOD_UNAVAILABLE: 'commerce.error.ORDER_PAYMENT_METHOD_UNAVAILABLE',
  'ORDER_PAYMENT_METHOD_UNAVAILABLE.payment_method_not_allowed_for_organization':
    'commerce.error.ORDER_PAYMENT_METHOD_UNAVAILABLE.payment_method_not_allowed_for_organization',
  'ORDER_PAYMENT_METHOD_UNAVAILABLE.payment_method_not_in_sales_channel':
    'commerce.error.ORDER_PAYMENT_METHOD_UNAVAILABLE.payment_method_not_in_sales_channel',
  ORDER_SALES_CHANNEL_MISMATCH: 'commerce.error.ORDER_SALES_CHANNEL_MISMATCH',
  ORDER_SALES_CHANNEL_NOT_ALLOWED: 'commerce.error.ORDER_SALES_CHANNEL_NOT_ALLOWED',
  ORDER_BELOW_MINIMUM_VALUE: 'commerce.error.ORDER_BELOW_MINIMUM_VALUE',
  LIMIT_INSUFFICIENT: 'commerce.error.LIMIT_INSUFFICIENT',
  CREDIT_LIMIT_NOT_GRANTED: 'commerce.error.CREDIT_LIMIT_NOT_GRANTED',
  CURRENCY_MISMATCH: 'commerce.error.CURRENCY_MISMATCH',
  ADDRESS_NOT_OWNED: 'commerce.error.ADDRESS_NOT_OWNED',
  // Issue #3292 — a Polish billing tax id whose last digit does not match.
  ORDER_BILLING_TAX_ID_INVALID: 'commerce.error.ORDER_BILLING_TAX_ID_INVALID',
  ORGANIZATION_SUSPENDED: 'commerce.error.ORGANIZATION_SUSPENDED',
  QUOTE_VALIDITY_ENDED: 'commerce.error.QUOTE_VALIDITY_ENDED',
  'QUOTE_VALIDITY_ENDED.lapsed': 'commerce.error.QUOTE_VALIDITY_ENDED.lapsed',
  'QUOTE_VALIDITY_ENDED.withdrawn': 'commerce.error.QUOTE_VALIDITY_ENDED.withdrawn',
  'QUOTE_VALIDITY_ENDED.unavailable': 'commerce.error.QUOTE_VALIDITY_ENDED.unavailable',
  // `specs/219-quote-base-document/` (FR-054) — a newer quote replaced the one the basket is priced at.
  'QUOTE_VALIDITY_ENDED.superseded': 'commerce.error.QUOTE_VALIDITY_ENDED.superseded',
  // Issue #3309 — an order from a quote is paid by the payer the quote names.
  QUOTE_PAYER_NOT_USABLE: 'commerce.error.QUOTE_PAYER_NOT_USABLE',
  'QUOTE_PAYER_NOT_USABLE.not_usable': 'commerce.error.QUOTE_PAYER_NOT_USABLE.not_usable',
  'QUOTE_PAYER_NOT_USABLE.not_permitted': 'commerce.error.QUOTE_PAYER_NOT_USABLE.not_permitted',
  'QUOTE_PAYER_NOT_USABLE.choose_in_cart': 'commerce.error.QUOTE_PAYER_NOT_USABLE.choose_in_cart',
  'QUOTE_PAYER_NOT_USABLE.mismatch': 'commerce.error.QUOTE_PAYER_NOT_USABLE.mismatch',
  ORGANIZATION_PERMISSION_REQUIRED: 'commerce.error.ORGANIZATION_PERMISSION_REQUIRED',
  // Issue #628 — a promotion's last use went between the cart and placement. One sentence with
  // or without a coupon: the backend's `with_coupon` names the code, which a URL never carries.
  PROMOTION_USAGE_LIMIT_REACHED: 'commerce.error.PROMOTION_USAGE_LIMIT_REACHED',
  // Issue #3638 — the coupon came off the cart; the failure page adds its code, the reason and the new total.
  ORDER_COUPON_REMOVED: 'commerce.error.ORDER_COUPON_REMOVED',
  // Issue #3654 — worded on the checkout itself, with the new total.
  ORDER_TOTAL_INCREASED: 'commerce.error.ORDER_TOTAL_INCREASED',
  // Issue #641 — one-click buy refused by the setting or the buyer's defaults; the token is the reason.
  ONE_CLICK_UNAVAILABLE: 'commerce.error.ONE_CLICK_UNAVAILABLE',
  'ONE_CLICK_UNAVAILABLE.setting_disabled': 'commerce.error.ONE_CLICK_UNAVAILABLE.setting_disabled',
  'ONE_CLICK_UNAVAILABLE.missing_defaults': 'commerce.error.ONE_CLICK_UNAVAILABLE.missing_defaults',
  'VALIDATION_FAILED.too_many_items': 'commerce.error.VALIDATION_FAILED.too_many_items',
  // Issue #943 — a quote request past its size limit: shorten the notes or split the quote.
  QUOTE_REQUEST_TOO_LARGE: 'commerce.error.QUOTE_REQUEST_TOO_LARGE',
  // A quick-order import refused before the file is read; the token names the limit it is over.
  QUICK_ORDER_IMPORT_TOO_LARGE: 'commerce.error.QUICK_ORDER_IMPORT_TOO_LARGE',
  'QUICK_ORDER_IMPORT_TOO_LARGE.file_bytes': 'commerce.error.QUICK_ORDER_IMPORT_TOO_LARGE.file_bytes',
  'QUICK_ORDER_IMPORT_TOO_LARGE.expanded_bytes': 'commerce.error.QUICK_ORDER_IMPORT_TOO_LARGE.expanded_bytes',
  'QUICK_ORDER_IMPORT_TOO_LARGE.rows': 'commerce.error.QUICK_ORDER_IMPORT_TOO_LARGE.rows',
  // `specs/154-sales-channel-access/` — the store refused the shopper rather than the action.
  SALES_CHANNEL_NOT_PERMITTED: 'auth.login.channelNotPermitted',
  SALES_CHANNEL_SIGN_IN_REQUIRED: 'access.signInRequired',
} as const satisfies Record<string, MessageKey>;

/**
 * Feature 194 — the sentence for an API error code read from a 200 body rather than a URL: the
 * code a quick-order build reports a `refused` line with. `null` for a code the table does not
 * name, so the caller says its own generic sentence instead of printing the code.
 */
export function commerceApiErrorKey(code: string): MessageKey | null {
  return Object.prototype.hasOwnProperty.call(COMMERCE_API_ERROR_KEYS, code)
    ? COMMERCE_API_ERROR_KEYS[code as keyof typeof COMMERCE_API_ERROR_KEYS]
    : null;
}

/** `/cart?error=<code>` — the cart's actions and the product page's redirecting ones. */
export const CART_ERRORS = defineUrlErrors({
  api: COMMERCE_API_ERROR_KEYS,
  own: {
    MISSING_PRODUCT: 'product.addToCartFailed',
    ADD_TO_CART_FAILED: 'product.addToCartFailed',
    ONE_CLICK_FAILED: 'product.oneClickFailed',
    QUANTITY_INVALID: 'cart.line.quantityInvalid',
    UPDATE_FAILED: 'cart.line.updateFailed',
    REMOVE_FAILED: 'cart.line.removeFailed',
    SIGN_IN_TO_SAVE: 'commerce.cart.error.signInToSave',
    NO_SHOPPING_LIST: 'commerce.cart.error.noShoppingList',
    SAVE_TO_LIST_FAILED: 'commerce.cart.error.saveToListFailed',
    APPLY_COUPON_FAILED: 'commerce.cart.error.applyCouponFailed',
    CONVERT_FAILED: 'commerce.cart.error.convertFailed',
    SUBMIT_FOR_APPROVAL_FAILED: 'cart.submitForApprovalFailed',
    BUYING_FOR_FAILED: 'cart.buyingFor.failed',
    FAILED: 'commerce.cart.error.FAILED',
  },
  generic: 'FAILED',
});

/**
 * `/checkout/failure?reason=<code>` — the placement's refusal, with the codes of the checkout's
 * sections (issue #2681): each section words its own module's refusals (`refusals` in
 * `lib/checkout/sections/contract.ts`). The core's own wording wins over a section's.
 */
export function checkoutErrorsWith(refusals: Readonly<Record<string, MessageKey>>) {
  return defineUrlErrors({
    api: { ...refusals, ...COMMERCE_API_ERROR_KEYS } as typeof COMMERCE_API_ERROR_KEYS,
    own: {
      PLACE_FAILED: 'commerce.checkout.placeFailed',
      FAILED: 'checkout.failure.generic',
    },
    generic: 'FAILED',
  });
}

/** `/checkout/failure?reason=<code>` — the placement's refusal, without any section's codes. */
export const CHECKOUT_ERRORS = checkoutErrorsWith({});

/**
 * The placement refusals after which the cart is not what the checkout showed: its coupon or a promotion
 * is gone, its prices were brought up to date, or it was changed elsewhere meanwhile.
 */
const CART_CHANGED_REFUSALS: ReadonlySet<string> = new Set([
  'ORDER_COUPON_REMOVED',
  'ORDER_CART_APPROVAL_REQUIRED.cart_approval_coupon_dropped',
  'PROMOTION_USAGE_LIMIT_REACHED',
  'CART_PRICE_CHANGED',
  'VERSION_CONFLICT.cart_changed',
  'VERSION_CONFLICT.cart_organization_changed',
]);

/** Whether the refusal `code` of an order leaves the buyer another cart than the one they ordered from. */
export function refusalChangedCart(code: string | undefined): boolean {
  return code !== undefined && CART_CHANGED_REFUSALS.has(code);
}

/** `/quick-order?problem=<code>` — the page's own refusals and the import's and build's. */
export const QUICK_ORDER_ERRORS = defineUrlErrors({
  api: COMMERCE_API_ERROR_KEYS,
  own: {
    no_input: 'quickOrder.problem.no_input',
    nothing_to_build: 'quickOrder.problem.nothing_to_build',
    preview_too_large: 'quickOrder.problem.preview_too_large',
    preview_full: 'quickOrder.problem.preview_full',
    // Issue #809 — the backend keeps the preview for an hour after its last write.
    preview_expired: 'quickOrder.problem.preview_expired',
    preview_unavailable: 'quickOrder.problem.preview_unavailable',
    import_failed: 'quickOrder.problem.import_failed',
    build_failed: 'quickOrder.problem.build_failed',
    // Issue #943 — a cart build whose answer did not come back: the lines may already be in the cart.
    build_unknown: 'quickOrder.problem.build_unknown',
  },
  // The page shows nothing for a code it does not know (`isCode`), so this is never read there.
  generic: 'build_failed',
});

/** The codes a cart line's quantity edit reports beside the line, with the minimum it carried. */
export const BELOW_MINIMUM_CODES: ReadonlySet<string> = new Set([
  'PRODUCT_BELOW_MINIMUM_QUANTITY',
  'PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY',
]);
