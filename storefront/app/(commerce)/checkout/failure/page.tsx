import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { FailurePanel } from '../../../../components/checkout/FailurePanel';
import { PaymentFailurePanel } from '../../../../components/checkout/PaymentFailurePanel';
import { getMyOrder } from '../../../../lib/api/orders';
import { retryOrderPayment } from '../../../../lib/api/payments';
import { isClosedOrder, offersPaymentRetry, paymentRetryDestination } from '../../../../lib/payment-retry';
import { getSessionCookie, readRemovedCouponFlash } from '../../../../lib/session';
import { orderCouponRemovedText } from '../../../../lib/checkout/coupon-removed';
import { getServerContext } from '../../../../lib/server-context';
import { CART_UNAVAILABLE, getCart } from '../../../../lib/api/cart';
import { cartLineNameWithVariant, cartLineUnavailableText, isShortOfStock } from '../../../../lib/cartMinimum';
import { StorefrontApiError, type RequestContext } from '../../../../lib/api/client';
import {
  checkoutSuccessUrl,
  parseReturnOutcome,
  paymentReturnUrl,
  resolvePostPaymentLanding,
} from '../../../../lib/payments/post-payment-landing';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { refusalChangedCart } from '../../../../lib/commerce-errors';
import { checkoutSections } from '../../../../lib/checkout/sections/compose';
import { placementErrors } from '../../../../lib/checkout/sections/host';
import { urlErrorText } from '../../../../lib/url-error-figures';
import { ORDER_ERRORS, paymentRetryRefusedHref } from '../../../../lib/orders/order-errors';
import { currencyMismatchText, isCurrencyMismatchReason, readCurrencyMismatch } from '../../../../lib/checkout/currency-mismatch';
import { tForLocale } from '../../../../lib/i18n/messages';
import { pageTitle } from '../../../../lib/seo/page-title';

/**
 * Checkout Failure Page — **two readers**, told different things (issue #287).
 *
 * *No `id`*: the buyer feature 036 wrote this page for. Placement threw, the
 * transaction rolled back, and the cart is intact — so the copy promises exactly
 * that, except after a refusal that changes the cart (`refusalChangedCart`), and "Try again" belongs on `/checkout`. One reason is
 * different (`cart_ordered`): another order was placed from the cart, and the
 * page leads to the orders. Its one caller
 * is `submitAction` in `../page.tsx`.
 *
 * *With an `id`*: the buyer the owner's ruling sends here — their order exists
 * and the payment did not settle. Both of the sentences above are false for
 * them: the placement completed the cart (`order-service.ts` sets
 * `cart.status = 'completed'`), and `/checkout` would place a second order for
 * goods they already owe for. They are offered one thing, paying *this* order.
 *
 * The `outcome` is a hint the buyer can bookmark and replay, so this page
 * re-applies the landing rule against the order's live payment status and
 * forwards rather than repeating a verdict the order has moved past.
 *
 * Authenticated, transactional → noindex.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('checkout.failure.title'), robots: { index: false, follow: false } };
}

export default async function CheckoutFailurePage({
  searchParams,
}: {
  searchParams: Promise<{
    reason?: string | string[];
    id?: string;
    outcome?: string;
    /** Issue #791 — the figures beside `reason`, typed values read through `lib/url-typed-values.ts`. */
    min?: string;
    sku?: string;
    minValue?: string;
    subtotal?: string;
    available?: string;
    total?: string;
    currency?: string | string[];
    /** Issue #3638 — why the coupon came off the cart. */
    why?: string | string[];
  }>;
}): Promise<ReactNode> {
  const { reason: rawReason, id, outcome: rawOutcome, currency: rawCurrency, why, ...figures } = await searchParams;
  const { locale, ctx } = await getServerContext();

  // The placement failure: no order was ever created, so there is nothing to
  // read and nothing to pay. Issue #745 — `reason` is a code, worded here; one
  // this page does not know reads as the generic failure, never as given.
  // Issue #791 — a minimum or credit-limit refusal names its figures when they
  // are in shape, and reads as its bare sentence when they are not.
  if (!id) {
    const currency = Array.isArray(rawCurrency) ? undefined : rawCurrency;
    const reason = Array.isArray(rawReason) ? 'FAILED' : rawReason;
    const mismatch = readCurrencyMismatch(reason, rawCurrency);
    const fallbackReason = isCurrencyMismatchReason(reason) ? 'ORDER_CURRENCY_MISMATCH' : reason;
    const couponText =
      reason === 'ORDER_COUPON_REMOVED'
        ? orderCouponRemovedText({ why, total: figures.total, currency }, await readRemovedCouponFlash(), tForLocale(locale), locale)
        : null;
    const text = mismatch
      ? currencyMismatchText(mismatch, tForLocale(locale))
      : (couponText ??
        // Issue #2681 — a checkout section words its own module's refusal codes.
        urlErrorText(placementErrors(checkoutSections()), fallbackReason, { ...figures, currency }, locale));
    // The cart was kept, so it says which lines are short and why, under the names the buyer knows:
    // the address carries none.
    const stockLines = reason === 'STOCK_UNAVAILABLE' ? await linesShortOfStock(locale, ctx) : [];
    return (
      <FailurePanel
        stockLines={stockLines}
        reason={text}
        alreadyOrdered={reason === 'VERSION_CONFLICT.cart_ordered'}
        cartChanged={refusalChangedCart(reason)}
        locale={locale}
      />
    );
  }

  const outcome = parseReturnOutcome(rawOutcome);
  const session = await getSessionCookie();
  if (!session) {
    return await localeRedirect(`/login?next=${encodeURIComponent(paymentReturnUrl(id, outcome))}`);
  }

  let order;
  try {
    order = await getMyOrder(session, id);
  } catch (err) {
    if (err instanceof StorefrontApiError && err.status === 404) {
      return await localeRedirect('/account/orders');
    }
    throw err;
  }

  const landing = resolvePostPaymentLanding({
    paymentStatus: order.paymentStatus,
    paymentKind: order.paymentMethod.kind,
    outcome,
  });
  // The payment settled after the buyer was sent here, or the notification is
  // still in flight. Either way this page's verdict is out of date.
  if (landing.kind === 'success') return await localeRedirect(checkoutSuccessUrl(order.id));
  if (landing.kind === 'pending') return await localeRedirect(paymentReturnUrl(order.id, outcome));

  // The order is over, so it is not waiting to be paid: its own page says where it stands.
  if (isClosedOrder(order.status)) return await localeRedirect(`/orders/${order.id}`);

  return (
    <PaymentFailurePanel
      businessId={order.businessId}
      orderId={order.id}
      reason={landing.reason}
      canRetry={offersPaymentRetry(order)}
      payAgainAction={payAgainAction}
      locale={locale}
    />
  );
}

/** The lines of the buyer's cart the shop has too few of; none when the cart cannot be read. */
async function linesShortOfStock(
  locale: string,
  ctx: RequestContext,
): Promise<Array<{ id: string; name: string; reason: string }>> {
  const session = await getSessionCookie();
  if (!session) return [];
  const result = await getCart({ session }, ctx).catch(() => CART_UNAVAILABLE);
  if (result === CART_UNAVAILABLE) return [];
  return result.cart.items.filter(isShortOfStock).map((item) => ({
    id: item.id,
    name: cartLineNameWithVariant(item, locale),
    reason: cartLineUnavailableText(item, locale),
  }));
}

/**
 * Start a fresh payment attempt for this order (issue #287).
 *
 * The same call the order page's control makes — this page is simply where a
 * gateway return puts the buyer, so it must not send them anywhere else to
 * find it. The redirect target is computed inside the `try` and taken outside
 * it: `redirect()` works by throwing, so calling it in the `try` would be
 * caught by the handler meant for API failures.
 *
 * A refusal goes to the order page's own `?error=` channel, as a code the
 * order page words (issue #745).
 */
async function payAgainAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const id = (formData.get('id') as string) ?? '';

  let target: string;
  try {
    const result = await retryOrderPayment(session, id);
    target = paymentRetryDestination(result) ?? paymentRetryRefusedHref(id, result.opened);
  } catch (err) {
    target = `/orders/${id}?error=${ORDER_ERRORS.failureCode(err, 'PAYMENT_RETRY_FAILED')}`;
  }
  return await localeRedirect(target);
}
