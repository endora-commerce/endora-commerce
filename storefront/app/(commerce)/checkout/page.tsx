import type { ReactNode } from 'react';
import { getSessionCookie, getAnonCartCookie, setRemovedCouponFlash } from '../../../lib/session';
import {
  CART_UNAVAILABLE,
  getCart,
  applyCartCoupon,
  clearCartCoupon,
  type CartCookieJar,
} from '../../../lib/api/cart';
import { listAddresses, createAddress } from '../../../lib/api/organization';
import { listDeliveryMethods, listPaymentMethods, listPaymentMethodsForPayer } from '../../../lib/api/methods';
import { listCheckoutPayers } from '../../../lib/api/related-payers';
import {
  CheckoutPayerScope,
  PayerAwarePaymentMethods,
  PayerSelector,
} from '../../../components/checkout/CheckoutPayer';
import { CheckoutForm } from '../../../components/checkout/CheckoutForm';
import { CheckoutReview, type CheckoutPreview, type PreviewSelection, type RefusedTotal } from '../../../components/checkout/CheckoutReview';
import { checkoutSections, sectionModule } from '../../../lib/checkout/sections/compose';
import {
  CheckoutSectionsMount,
  placementErrors,
  placeWithSectionInputs,
  presentSections,
  readCheckoutSections,
  runAfterPlaced,
  sectionExtensions,
} from '../../../lib/checkout/sections/host';
import { listCountries } from '../../../lib/api/dictionary';
import { placeOrder, previewOrderTotal } from '../../../lib/api/orders';
import { getProductDisplayMode, PRICING_UNAVAILABLE } from '../../../lib/api/pricing';
import { classifyCouponRemoved, couponRemovedFailureHref, couponRemovedText } from '../../../lib/checkout/coupon-removed';
import { classifyCurrencyMismatch, currencyMismatchFailureHref } from '../../../lib/checkout/currency-mismatch';
import { getMyCreditLimit } from '../../../lib/api/credit-limit';
import { CreditLimitWidget } from '../../../components/CreditLimitWidget';
import { getResolvedQuickOrderDefaults } from '../../../lib/api/quick-order';
import { clearCheckoutDraft, readCheckoutDraft, writeCheckoutDraft } from '../../../lib/api/checkout-draft';
import {
  checkoutDraftFromForm,
  restoreCheckoutDraft,
  type ResolvedCheckoutAddresses,
  type RestoredCheckout,
} from '../../../lib/checkout/checkout-draft';
import { KeptDeliveryChoice } from '../../../components/checkout/KeptDeliveryChoice';
import { settledWithin } from '../../../lib/reviews/product-reviews-read';
import { ShippingMethods } from '../../../components/checkout/ShippingMethods';
import { offeredRegisteredAddress, registeredBillingAddress, savedAtSamePlace } from '../../../lib/checkout/registered-address';
import { AddressSection } from '../../../components/checkout/AddressSection';
import { isPersonalOrganization, placeOrderLabelKey } from '../../../lib/account/organization-area';
import {
  payerSelectablePaymentMethods,
  selectablePaymentMethods,
} from '../../../lib/checkout/payment-method-eligibility';
import { tForLocale } from '../../../lib/i18n/messages';
import { format } from '../../../lib/i18n/format';
import {
  CouponField,
  CouponScope,
  type CouponActionState,
} from '../../../components/checkout/CouponField';
import { cartDiscounts } from '../../../lib/cart-discounts';
import { revalidatePath } from 'next/cache';
import { getServerContext } from '../../../lib/server-context';
import { OrganizationModerationBanner } from '../../../components/OrganizationModerationBanner';
import { StorefrontApiError } from '../../../lib/api/client';
import { CHECKOUT_ERRORS } from '../../../lib/commerce-errors';
import { filterPaymentMethodsForApplePaySupport } from '../../../lib/apple-pay';
import { errorFiguresQuery, urlErrorText } from '../../../lib/url-error-figures';
import { readMoney } from '../../../lib/url-typed-values';
import { getMe } from '../../../lib/api/account';
import { BeginCheckoutTracker } from '../../../components/analytics/EcommerceTrackers';
import {
  deliveryChoicesFromFormData,
  ensureShippingAdapterDataOnFormData,
  KEPT_FIELD_PREFIX,
  SHIPPING_ADAPTER_DATA_PREFIX,
} from '../../../lib/checkout/shipping-adapter-data';
import type { Metadata } from 'next';
import { organizationCompanyTaxId } from '@endora-commerce/contracts';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { amountSide } from '../../../lib/orders/total-rows';
import { LocalizedLink } from '../../../lib/i18n/localized-link';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('commerce.checkout.heading'), robots: { index: false, follow: false } };
}

/**
 * Issue #3642 — how long checkout waits on the kept draft, to read it, write it after a refusal
 * or clear it after a placement. It is a convenience: past this the page opens fresh and the
 * redirect leaves without it.
 */
const DRAFT_WAIT_MS = 2_000;

/**
 * Checkout (T157 / FR-046, FR-049). One page, four sections — pick a
 * delivery address + a billing address from the org's saved set, choose
 * delivery + payment methods, optionally add a promotion code or note,
 * and submit. The submit calls `POST /orders`; on success we redirect to
 * the confirmation page at `/orders/[id]`.
 *
 * Anonymous shoppers are bounced to /login first because order placement
 * needs an authenticated session.
 */

/** A parameter given once; a repeated one is out of shape. */
const one = (value: string | string[] | undefined): string | undefined => (typeof value === 'string' ? value : undefined);

export default async function CheckoutPage({ searchParams }: {
  /**
   * Issue #745 — of `error`, one code is read: the refusal of an order that costs more than this
   * page showed (issue #3654), with its figures. Every other refusal goes to `/checkout/failure`,
   * so any other code a link puts there is not read. Issue #1250 — nor is `couponError`: the
   * coupon action answers its refusal as state rather than a redirect.
   */
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/checkout');

  const jar: CartCookieJar = await readJar();
  // Feature 036 (T039) — resolve the active locale so checkout components
  // can render their copy in PL/EN.
  const { locale, ctx, modules, defaultCurrency, timeZone } = await getServerContext();

  let loaded: [
    Awaited<ReturnType<typeof getCart>>,
    Awaited<ReturnType<typeof listAddresses>>,
    Awaited<ReturnType<typeof listDeliveryMethods>>,
    Awaited<ReturnType<typeof listPaymentMethods>>,
    Awaited<ReturnType<typeof getMyCreditLimit>> | null,
    Awaited<ReturnType<typeof getMe>> | null,
    Awaited<ReturnType<typeof getResolvedQuickOrderDefaults>> | null,
    Awaited<ReturnType<typeof listCountries>>,
    Awaited<ReturnType<typeof readCheckoutSections>>,
    Awaited<ReturnType<typeof readCheckoutDraft>>,
  ];
  try {
    loaded = await Promise.all([
      getCart(jar, ctx),
      listAddresses(session),
      // For the channel the buyer is shopping: a method is offered per channel.
      listDeliveryMethods(ctx),
      listPaymentMethods(ctx),
      // Credit limit is optional context — an org without a granted limit (or a
      // failing lookup) must not bounce a logged-in buyer to login or crash the
      // page. Downstream already treats a null limit as "no credit option".
      getMyCreditLimit(session).catch(() => null),
      getMe(session).catch(() => null),
      // Feature 039 (US2) — resolved default ordering preferences to pre-select.
      getResolvedQuickOrderDefaults(session).catch(() => null),
      // Feature 049 — active countries for the address country picker.
      listCountries({ locale }).catch(() => []),
      // Issue #2681 — the checkout's sections (`lib/checkout/sections/`), the review-request consent
      // among them: never rejects, and holds the page for half a second at most.
      readCheckoutSections(checkoutSections(), { session, ctx, modules, locale }),
      // Issue #3642 — what the buyer chose before a refused placement; none when it cannot be read.
      settledWithin(DRAFT_WAIT_MS, readCheckoutDraft(session), null),
    ]);
  } catch (err) {
    // A stale/expired `b2b_session` cookie is still truthy, so it slips past
    // the `!session` guard above but the backend rejects it with 401. Treat
    // that as "not logged in" and bounce to login with a return path, rather
    // than crashing the page with an unhandled UNAUTHORIZED error.
    if (err instanceof StorefrontApiError && err.status === 401) {
      return await localeRedirect('/login?next=/checkout');
    }
    throw err;
  }
  const [
    cartResult,
    addresses,
    deliveryMethods,
    paymentMethodsRaw,
    creditLimit,
    me,
    defaults,
    countries,
    sections,
    draft,
  ] = loaded;
  // `carts` is not present (issue #132). There is nothing to check out, and the
  // cart page owns the copy that says so — sending the buyer there is one
  // absence explained in one place rather than two.
  if (cartResult === CART_UNAVAILABLE) return await localeRedirect('/cart');
  const cart = cartResult.cart;
  const discounts = cartDiscounts(cart);
  const canTransact = me?.organization?.canTransact ?? true;
  // Keep granted credit as a candidate until preview can price the selected method.
  // The stored subtotal can be stale or in a different currency.
  let paymentMethods = selectablePaymentMethods(paymentMethodsRaw, {
    creditAvailable: creditLimit?.availableAmount ?? null,
  });

  // `specs/182-related-payers/` (FR-060, FR-066) — the payers this buyer may name at
  // checkout (on the buyer's terms; a payer's-terms link is chosen on the cart), and each
  // payer's own payment methods. None ⇒ no *Paid by* choice and checkout is unchanged.
  // RP-16 (c) — the credit method is offered for a payer by the buyer's own rule, on the
  // payer's available credit, which the payer list carries.
  // FR-060, FR-110 — a cart bought for a payer on its terms fixes that payer here.
  const fixedPayerId = cart.buyingFor?.terms === 'payer' ? cart.buyingFor.organizationId : null;
  const payers = modules.isPresent('related_payers')
    ? (await listCheckoutPayers(session, ctx)).filter((p) =>
        fixedPayerId ? p.payerOrganizationId === fixedPayerId : p.commercialTerms === 'buyer',
      )
    : [];
  const methodsByPayer: Record<string, typeof paymentMethods> = {};
  for (const payer of payers) {
    methodsByPayer[payer.payerOrganizationId] = payerSelectablePaymentMethods(
      await listPaymentMethodsForPayer(session, ctx, payer.payerOrganizationId),
      payer,
    );
  }

  /**
   * **No gateway is collapsed here, deliberately.**
   *
   * Five blocks used to stand in this place, one per gateway: each read that
   * gateway's `storefront-config`, and when its display mode was `redirect`
   * replaced its seeded sub-method rows (card, BLIK, pay-by-link, wallets) with
   * one row carrying a vendor renderer key. `specs/134-paid-module-extraction/`
   * T041 (ruling O-1(b)) moves every gateway's checkout UI out of this
   * repository as a fragment, and the config endpoints they called are served
   * by modules a free instance does not have — so the collapse is the
   * fragment's to re-add in the shop's own storefront, beside the renderer it
   * registers. What stays is the catalogue exactly as `payment_methods`
   * returned it, which is what the default row was always able to render.
   */

  // Why the buyer cannot submit, if they cannot. Both counts are off the *final*
  // lists — after the credit-limit eligibility filter and the gateway collapses
  // above — because an option checkout does not render is not an option. An
  // empty list covers both an unconfigured shop and a switched-off module
  // (`delivery_methods` for one, `payment_methods` / `payments` for the other),
  // which `listDeliveryMethods` and `listPaymentMethods` degrade to the same
  // empty answer. Which reason wins is `placeOrderBlock`'s and not this page's.
  const tr = tForLocale(locale);

  if (cart.items.length === 0) {
    return (
      <div className="b2b-auth">
        <h1>{tr('commerce.checkout.heading')}</h1>
        <p>{tr('commerce.checkout.empty')}</p>
        <p>
          <LocalizedLink href="/catalog">{tr('commerce.common.browseCatalog')}</LocalizedLink>
        </p>
      </div>
    );
  }

  // Issue #750 (`specs/170-organization-roles/`, FR-031) — a basket the member's role must send
  // for approval first, one already awaiting it, or one the organization blocks (rejected by its
  // admin, or a rejected/completed cart — owner ruling on PR #754) cannot be placed: placement
  // refuses it. The verdict is the one the cart page renders its primary control from, the
  // backend's `primaryCta` derived from the role and the cart's state, so this page does not
  // judge it a second time. The cart page carries the notice and the control that applies.
  if (
    cart.primaryCta === 'submit_for_approval' ||
    cart.primaryCta === 'awaiting_approval' ||
    cart.primaryCta === 'blocked_by_organization'
  ) {
    return await localeRedirect('/cart');
  }

  // `specs/215-product-reviews/` FR-064 — a buyer-only section (the review-request consent) is the
  // customer's own: not shown to an administrator acting for them, nor when the account is unread.
  const actingForThemselves = me !== null && me.impersonation === null;

  // Feature 036 (US2) — the buyer may pick a saved address or enter a new one,
  // so an empty saved-address book no longer blocks checkout.
  const deliveryAddrs = addresses.filter((a) => a.kind === 'delivery');
  const billingAddrs = addresses.filter((a) => a.kind === 'billing');
  // Match PaymentMethods' first render. Apple Pay can become available after hydration.
  const paymentMethodsFor = (payerId: string | null) => filterPaymentMethodsForApplePaySupport(
    payerId ? methodsByPayer[payerId] ?? [] : paymentMethods, false,
  );
  // Issue #3642 — a draft kept after a refused placement of this cart takes precedence over the
  // buyer's saved defaults. What is no longer offered is not restored, and is named. A payer the
  // page fixes wins over the kept one, and is the one precedence point: the cart's *Buying for*
  // here, and the payer a quote names once the preview has said so (below).
  const restoreFor = (pagePayerId: string | null) => restoreCheckoutDraft(draft, {
    cartId: cart.id,
    deliveryMethods,
    paymentMethodsFor,
    payers,
    fixedPayerId: pagePayerId,
    deliveryAddresses: deliveryAddrs,
    billingAddresses: billingAddrs,
  });
  let restored = restoreFor(fixedPayerId);
  const initialPayerId = fixedPayerId ?? restored?.payerOrganizationId ?? null;
  const initialPayer = payers.find((payer) => payer.payerOrganizationId === initialPayerId);
  let initialPaymentMethods = paymentMethodsFor(initialPayerId);
  const preferredDeliveryId = restored?.deliveryMethodId ?? defaults?.deliveryMethodId ?? null;
  const preferredPaymentId = restored?.paymentMethodId ?? (initialPayerId ? null : defaults?.paymentMethodId ?? null);
  const preferredShippingAddressId = restored?.deliveryAddressId ?? defaults?.shippingAddressId ?? null;
  const preferredBillingAddressId = restored?.billingSameAsShipping === true ? null
    : restored?.billingAddressId ?? defaults?.billingAddressId ?? null;
  const preferredPayerBillingAddressId = restored?.payerBillingAddressId ?? null;
  const selection: PreviewSelection = {
    payerOrganizationId: initialPayerId ?? '',
    deliveryMethodId: preselectedId(deliveryMethods, preferredDeliveryId),
    paymentMethodId: preselectedId(initialPaymentMethods, preferredPaymentId),
    billingAddressId: initialPayerId ? preselectedId(initialPayer?.billingAddresses ?? [], preferredPayerBillingAddressId)
      : preferredBillingAddressId ? preselectedId(billingAddrs, preferredBillingAddressId)
        : preselectedId(deliveryAddrs, preferredShippingAddressId),
  };
  const [firstPreview, priceDisplay] = await Promise.all([
    readCheckoutPreview(session, ctx, selection),
    // One display mode for the basket, resolved from its first line as the cart page resolves it.
    getProductDisplayMode(cart.items[0]!.productId, ctx),
  ]);
  let preview = firstPreview;
  // The catalogue and preview can straddle a payment-method edit. Drop only the
  // newly refused method and preview the replacement; placement still binds.
  let paymentCurrencyChanged = false;
  const withoutRefusedMethods = async (): Promise<void> => {
    while (preview.kind === 'currency-mismatch' && preview.detail?.reason === 'ORDER_CURRENCY_MISMATCH.payment'
      && selection.paymentMethodId) {
      const refused = selection.paymentMethodId;
      paymentCurrencyChanged = true;
      paymentMethods = paymentMethods.filter((method) => method.id !== refused);
      for (const payer of payers) {
        methodsByPayer[payer.payerOrganizationId] = (methodsByPayer[payer.payerOrganizationId] ?? [])
          .filter((method) => method.id !== refused);
      }
      initialPaymentMethods = initialPaymentMethods.filter((method) => method.id !== refused);
      selection.paymentMethodId = preselectedId(initialPaymentMethods, null);
      preview = await readCheckoutPreview(session, ctx, selection);
    }
  };
  await withoutRefusedMethods();
  // Issue #3309 — an order placed from a quote is paid by the payer the quote names: the page takes
  // it and offers no other. One that cannot pay is said by the review, which blocks the order.
  const quotePayer = preview.kind === 'ready' ? preview.totals.quotePayer ?? null : null;
  const quotePayerId = quotePayer?.refusal === null ? quotePayer.payerOrganizationId : null;
  if (quotePayerId !== null && quotePayerId !== selection.payerOrganizationId) {
    const named = payers.find((payer) => payer.payerOrganizationId === quotePayerId);
    if (named) {
      // Issue #3642 — the quote's payer joins the fixed payer: what was kept is judged again for it.
      restored = restoreFor(fixedPayerId ?? quotePayerId);
      initialPaymentMethods = filterPaymentMethodsForApplePaySupport(methodsByPayer[quotePayerId] ?? [], false);
      selection.payerOrganizationId = quotePayerId;
      selection.paymentMethodId = preselectedId(initialPaymentMethods, restored?.paymentMethodId ?? null);
      selection.billingAddressId = preselectedId(named.billingAddresses, restored?.payerBillingAddressId ?? null);
      preview = await readCheckoutPreview(session, ctx, selection);
      await withoutRefusedMethods();
    }
  }
  const keepsQuotePayer = quotePayer?.refusal === null && (quotePayerId ?? '') === selection.payerOrganizationId;
  const { error, total, currency } = await searchParams;
  const refusedTotal: RefusedTotal | null = error === 'ORDER_TOTAL_INCREASED'
    ? {
        text: urlErrorText(CHECKOUT_ERRORS, error, { total: one(total), currency: one(currency) }, locale) ?? '',
        bare: tr('commerce.error.ORDER_TOTAL_INCREASED'),
        now: readMoney(one(total), one(currency)),
      }
    : null;
  const side = amountSide(priceDisplay === null || priceDisplay === PRICING_UNAVAILABLE ? null : priceDisplay.displayMode);

  return (
    <div className="b2b-auth max-w-[720px]">
      {/* Feature 049 — GA4 begin_checkout (no-op unless Enhanced Ecommerce is on). */}
      <BeginCheckoutTracker
        currency={cart.subtotal.currency}
        items={cart.items.map((it) => ({
          sku: it.productSku ?? it.productId,
          name: it.productName ?? it.productId,
          price: it.unitPrice.amount,
          quantity: it.quantity,
          currency: it.unitPrice.currency,
        }))}
      />
      <h1>{tr('commerce.checkout.heading')}</h1>
      <OrganizationModerationBanner
        status={me?.organization?.status}
        message={me?.organization?.moderationMessage ?? null}
        locale={locale}
      />

      {/* Issue #3638 — this read of the cart took a coupon off: the summary below is already without it. */}
      {cart.couponDroppedThisRead ? (
        <p role="status" className="mt-2 rounded-sm border border-[#fde68a] bg-[#fef7e7] px-[10px] py-[8px] text-[12px] text-[#b45309]">
          {couponRemovedText(cart.couponDroppedThisRead, tr)}
        </p>
      ) : null}

      {/* Issue #1250 — the coupon form sits after the checkout form, not inside it. */}
      <CouponScope action={couponAction}>
        <CheckoutForm action={submitAction} className="b2b-auth__form">
          <CheckoutPayerScope
            // While the quote's payer cannot pay, no other is offered: the review says what stops the order.
            payers={quotePayer?.refusal && !fixedPayerId ? [] : payers}
            initialPayerId={selection.payerOrganizationId || null}
            fixedBy={fixedPayerId ? 'cart' : keepsQuotePayer ? 'quote' : null}
          >
          {restored?.unavailable.payer ? (
            <p role="status" className="b2b-auth__hint">
              {format(tr('commerce.checkout.draft.payerGone'), { name: restored.unavailable.payer })}
            </p>
          ) : null}
          <PayerSelector
            locale={locale}
            organizationName={me?.organization?.legalName || me?.organization?.name || null}
          />
          {restored?.unavailable.deliveryAddress ? (
            <p role="status" className="b2b-auth__hint">{tr('commerce.checkout.draft.deliveryAddressGone')}</p>
          ) : null}
          {restored?.unavailable.billingAddress ? (
            <p role="status" className="b2b-auth__hint">{tr('commerce.checkout.draft.billingAddressGone')}</p>
          ) : null}
          <AddressSection
            deliveryAddresses={deliveryAddrs}
            billingAddresses={billingAddrs}
            locale={locale}
            personalOrganization={isPersonalOrganization(me?.organization ?? null)}
            countries={countries}
            registeredAddress={offeredRegisteredAddress(me, billingAddrs, countries)}
            preferredShippingAddressId={preferredShippingAddressId}
            preferredBillingAddressId={preferredBillingAddressId}
            initialBillingSame={restored?.billingSameAsShipping ?? undefined}
            initialBillingCompanyName={restored?.billingCompanyName ?? undefined}
            initialBillingTaxId={restored?.billingTaxId ?? undefined}
            initialCompanyInvoice={restored?.companyInvoice
              ?? Boolean(restored?.billingCompanyName || restored?.billingTaxId)}
            preferredPayerBillingAddressId={restored?.payerBillingAddressId ?? null}
            organizationName={me?.organization?.legalName || me?.organization?.name || null}
            // A personal Organization's tax id is a placeholder, never a default (#757, #767).
            organizationTaxId={me?.organization ? organizationCompanyTaxId(me.organization) : null}
          />

          {restored?.unavailable.deliveryMethod ? (
            <p role="status" className="b2b-auth__hint">
              {format(tr('commerce.checkout.draft.deliveryMethodGone'), { name: restored.unavailable.deliveryMethod })}
            </p>
          ) : null}
          <ShippingMethods
            methods={deliveryMethods}
            preferredId={preferredDeliveryId}
            pricesNet={side === 'net'}
            locale={locale}
          />
          <KeptDeliveryPoint restored={restored} t={tr} />

          {restored?.unavailable.paymentMethod ? (
            <p role="status" className="b2b-auth__hint">
              {format(tr('commerce.checkout.draft.paymentMethodGone'), { name: restored.unavailable.paymentMethod })}
            </p>
          ) : null}
          <PayerAwarePaymentMethods
            methods={paymentMethods}
            methodsByPayer={methodsByPayer}
            currency={defaultCurrency}
            preferredId={(selection.payerOrganizationId ? null : restored?.paymentMethodId) ?? defaults?.paymentMethodId ?? null}
            // Keyed by whoever pays as the page opens (fixed, quote-named or kept), so the ticked
            // method is the one the first preview was counted for.
            preferredByPayer={selection.payerOrganizationId && restored?.paymentMethodId
              ? { [selection.payerOrganizationId]: restored.paymentMethodId } : {}}
            pricesNet={side === 'net'}
            locale={locale}
          />
          </CheckoutPayerScope>

          <CouponField applied={discounts.coupon} promotion={discounts.promotion} locale={locale} />
          <div className="b2b-auth__field">
            <label htmlFor="note">{tr('commerce.checkout.note')}</label>
            <textarea
              id="note"
              name="customerNote"
              rows={3}
              maxLength={4000}
              placeholder=" "
              defaultValue={restored?.customerNote ?? ''}
            />
          </div>

          {/* Issue #2681 — the one mount point of the checkout's sections, in `order`, then `id`. */}
          <CheckoutSectionsMount sections={sections} buyer={actingForThemselves} t={tr} locale={locale} />

          <CheckoutReview
            action={checkoutPreviewAction}
            initial={{ selection, result: preview }}
            initialPaymentNotice={paymentCurrencyChanged ? tr(selection.paymentMethodId
              ? 'commerce.checkout.currencyPaymentChanged' : 'commerce.checkout.currencyPaymentRefresh') : null}
            cart={{
              items: cart.items.map(({ id, productId, displayName, productName, productSku, variantSku, variantLabel, quantity, unitPrice, lineGross, unavailable, unavailableReason, orderableQuantity, belowMinimum }) => ({
                id, productId, quantity, unitPrice,
                ...(displayName !== undefined ? { displayName } : {}),
                ...(productName !== undefined ? { productName } : {}),
                ...(productSku !== undefined ? { productSku } : {}),
                ...(variantSku ? { variantSku } : {}),
                ...(variantLabel ? { variantLabel } : {}),
                ...(lineGross ? { lineGross } : {}),
                ...(unavailable !== undefined ? { unavailable } : {}),
                ...(unavailableReason !== undefined ? { unavailableReason } : {}),
                ...(orderableQuantity !== undefined ? { orderableQuantity } : {}),
                ...(belowMinimum !== undefined ? { belowMinimum } : {}),
              })),
              subtotal: cart.subtotal,
              ...(discounts.total ? { discount: discounts.total } : {}),
              ...(cart.grandTotal !== undefined ? { grandTotal: cart.grandTotal } : {}),
              ...(cart.vat?.discountNet !== undefined ? { discountNet: cart.vat.discountNet } : {}),
            }}
            locale={locale}
            refusedTotal={refusedTotal}
            deliveryMethodCount={deliveryMethods.length}
            canTransact={canTransact}
            placeOrderKey={placeOrderLabelKey(me?.organization, 'commerce.checkout.placeOrder')}
            moderationMessage={me?.organization?.moderationMessage ?? null}
            quoteRequestsPresent={modules.isPresent('quote_requests')}
            creditLimit={creditLimit ? { availableAmount: creditLimit.availableAmount, currency: creditLimit.currency } : null}
            payerCredits={Object.fromEntries(
              payers.flatMap((payer) =>
                payer.creditAvailable !== null && payer.creditCurrency !== null
                  ? [[payer.payerOrganizationId, {
                      availableAmount: payer.creditAvailable,
                      currency: payer.creditCurrency,
                      methodIds: (methodsByPayer[payer.payerOrganizationId] ?? [])
                        .filter((method) => method.kind === 'credit_limit')
                        .map((method) => method.id),
                    }]]
                  : [],
              ),
            )}
            creditSummary={creditLimit ? <CreditLimitWidget limit={creditLimit} locale={locale} timeZone={timeZone} /> : null}
            side={side}
            buyerCreditMethodIds={paymentMethods.filter((method) => method.kind === 'credit_limit').map((method) => method.id)}
          />
        </CheckoutForm>
      </CouponScope>
    </div>
  );
}

/**
 * Issue #3642 — the pickup point and the carrier's adapter data kept after a refused placement,
 * for the delivery method they were chosen for. Sent under their own `kept.` names, so a carrier
 * picker's own fields, which come first, win whenever they hold a choice; shown and sent only
 * while that method is selected (`KeptDeliveryChoice`), and placement takes them for no other
 * method. A point whose method is gone is named instead.
 */
function KeptDeliveryPoint({ restored, t }: {
  restored: RestoredCheckout | null;
  t: ReturnType<typeof tForLocale>;
}): ReactNode {
  if (restored?.unavailable.deliveryPoint) {
    return (
      <p role="status" className="b2b-auth__hint">
        {format(t('commerce.checkout.draft.deliveryPointGone'), { name: restored.unavailable.deliveryPoint })}
      </p>
    );
  }
  const point = restored?.deliveryPoint ?? null;
  const adapterData = restored?.shippingAdapterData ?? null;
  const methodId = restored?.deliveryMethodId;
  if ((!point && !adapterData) || !methodId) return null;
  const name = point ? point.label ?? point.pointId : '';
  return (
    <KeptDeliveryChoice methodId={methodId}>
      {point ? format(t('commerce.checkout.draft.deliveryPoint'), { name: point.address ? `${name}, ${point.address}` : name }) : null}
      <input type="hidden" name={`${KEPT_FIELD_PREFIX}deliveryMethodId`} value={methodId} />
      {point ? (
        <>
          <input type="hidden" name={`${KEPT_FIELD_PREFIX}deliveryPointProvider`} value={point.provider} />
          <input type="hidden" name={`${KEPT_FIELD_PREFIX}deliveryPointId`} value={point.pointId} />
          {point.label ? <input type="hidden" name={`${KEPT_FIELD_PREFIX}deliveryPointLabel`} value={point.label} /> : null}
          {point.address ? <input type="hidden" name={`${KEPT_FIELD_PREFIX}deliveryPointAddress`} value={point.address} /> : null}
        </>
      ) : null}
      {Object.entries(adapterData ?? {}).map(([key, value]) => (
        <input key={key} type="hidden" name={`${KEPT_FIELD_PREFIX}${SHIPPING_ADAPTER_DATA_PREFIX}${key}`} value={value} />
      ))}
    </KeptDeliveryChoice>
  );
}

/** The method the checkout section preselects: the buyer's default when offered, else the first. */
function preselectedId(methods: ReadonlyArray<{ id: string }>, preferredId: string | null): string {
  if (preferredId !== null && methods.some((m) => m.id === preferredId)) return preferredId;
  return methods[0]?.id ?? '';
}

/** The preview carries the minimum and quote verdicts (feature 155 / #167) as well as totals. */
async function readCheckoutPreview(
  session: string,
  ctx: Awaited<ReturnType<typeof getServerContext>>['ctx'],
  { deliveryMethodId, paymentMethodId, payerOrganizationId, billingAddressId }: PreviewSelection,
): Promise<CheckoutPreview> {
  if (!deliveryMethodId || !paymentMethodId) return { kind: 'idle' };
  try {
    const totals = await previewOrderTotal(session, {
      deliveryMethodId, paymentMethodId,
      ...(payerOrganizationId ? { payerOrganizationId } : {}),
      ...(billingAddressId ? { billingAddressId } : {}),
    }, ctx);
    return totals ? { kind: 'ready', totals } : { kind: 'unavailable' };
  } catch (error) {
    if (error instanceof StorefrontApiError) {
      if (error.code === 'ORDER_CURRENCY_MISMATCH') {
        return { kind: 'currency-mismatch', detail: classifyCurrencyMismatch(error.details) };
      }
      if (error.code === 'CART_PRODUCT_UNPRICED' || error.code === 'PRODUCT_NOT_FOUND') {
        return { kind: 'product-refusal', code: error.code };
      }
    }
    return { kind: 'unavailable' };
  }
}

async function checkoutPreviewAction(selection: PreviewSelection): Promise<CheckoutPreview> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return { kind: 'unavailable' };
  const { ctx } = await getServerContext();
  return readCheckoutPreview(session, ctx, selection);
}

async function readJar(): Promise<CartCookieJar> {
  const session = await getSessionCookie();
  const anon = await getAnonCartCookie();
  return {
    ...(session ? { session } : {}),
    ...(anon ? { anon } : {}),
  };
}

/**
 * Feature 036 (US2) — resolve the order payload from the checkout form: saved
 * address ids are used as-is; newly entered addresses are created in the org
 * address book first and referenced by their returned id.
 */
async function buildPlaceOrderPayload(
  session: string,
  formData: FormData,
  /** Issue #3642 — filled as addresses resolve, so a refusal keeps one created before it. */
  resolved: ResolvedCheckoutAddresses = {},
): Promise<Parameters<typeof placeOrder>[1]> {
  const field = (name: string): string => ((formData.get(name) as string | null) ?? '').trim();
  async function resolveAddress(kind: 'delivery' | 'billing', prefix: string): Promise<string> {
    const savedId = field(`${prefix}AddressId`);
    if (savedId) return savedId;
    const created = await createAddress(session, {
      kind,
      recipientName: field(`${prefix}_recipientName`),
      street: field(`${prefix}_street`),
      city: field(`${prefix}_city`),
      postalCode: field(`${prefix}_postalCode`),
      country: field(`${prefix}_country`),
      ...(field(`${prefix}_phone`) ? { phone: field(`${prefix}_phone`) } : {}),
    });
    return created.id;
  }
  const promo = (formData.get('promotionCode') as string | null) || undefined;
  const note = (formData.get('customerNote') as string | null) || undefined;
  const deliveryAddressId = await resolveAddress('delivery', 'delivery');
  resolved.deliveryAddressId = deliveryAddressId;
  // `specs/182-related-payers/` — with a payer, billing is one of the payer's addresses and
  // the company data is the payer's: no override is sent (FR-061, FR-062).
  const payerOrganizationId = field('payerOrganizationId');
  const billingAddressId = payerOrganizationId
    ? field('payerBillingAddressId')
    : formData.get('billingSameAsShipping') != null
      ? deliveryAddressId
      : field('billingRegisteredAddress')
        ? await saveRegisteredAddress(session)
        : await resolveAddress('billing', 'billing');
  if (!payerOrganizationId) resolved.billingAddressId = billingAddressId;
  const billingCompanyName = payerOrganizationId ? '' : field('billingCompanyName');
  const billingTaxId = payerOrganizationId ? '' : field('billingTaxId');
  const selectedDeliveryMethodId = (formData.get('deliveryMethodId') as string) ?? '';
  // Feature 068 — a delivery adapter's own fields, via shippingAdapterData. Issue #3642 — a field
  // written twice takes its first non-empty value, and a point or adapter data kept after a refused
  // order fills in only what the carrier's picker left empty, for its own method only.
  ensureShippingAdapterDataOnFormData(formData);
  const { deliveryPoint, shippingAdapterData } = deliveryChoicesFromFormData(formData, selectedDeliveryMethodId);
  const expectedTotal = field('expectedTotal');
  const expectedTotalCurrency = field('expectedTotalCurrency');
  return {
    deliveryAddressId,
    billingAddressId,
    deliveryMethodId: selectedDeliveryMethodId,
    paymentMethodId: (formData.get('paymentMethodId') as string) ?? '',
    ...(expectedTotal && expectedTotalCurrency
      ? { expectedTotal: { amount: expectedTotal, currency: expectedTotalCurrency } }
      : {}),
    ...(payerOrganizationId ? { payerOrganizationId } : {}),
    ...(promo ? { promotionCode: promo } : {}),
    ...(note ? { customerNote: note } : {}),
    ...(billingCompanyName ? { billingCompanyName } : {}),
    ...(billingTaxId ? { billingTaxId } : {}),
    ...(deliveryPoint ? { deliveryPoint } : {}),
    ...(shippingAdapterData ? { shippingAdapterData } : {}),
  };
}

/**
 * Issue #3822 — the company's registered address as a saved billing address. Everything is read again:
 * the form only says that it was chosen, and an order sent twice, from a page opened before the first
 * try, finds the address the first one saved.
 */
async function saveRegisteredAddress(session: string): Promise<string> {
  const [me, addresses] = await Promise.all([getMe(session), listAddresses(session)]);
  const address = registeredBillingAddress(me.organization);
  if (!address) throw new Error('The registered address is no longer complete.');
  return (savedAtSamePlace(addresses, address) ?? await createAddress(session, { kind: 'billing', ...address })).id;
}

async function submitAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/checkout');

  const { ctx, modules, locale } = await getServerContext();
  // Issue #2681 — the sections whose module is present: only they hand input, word a refusal or
  // run after the order. What their fields held is not kept in the draft below.
  const sections = presentSections(checkoutSections(), modules);
  let order;
  let dropped: ReadonlySet<string> = new Set();
  const resolved: ResolvedCheckoutAddresses = {};
  try {
    // The action's own request carries the channel the buyer is shopping, and
    // the placement has to be told: see `placeOrder`.
    const payload = await buildPlaceOrderPayload(session, formData, resolved);
    ({ order, dropped } = await placeWithSectionInputs(
      (body) => placeOrder(session, body, ctx),
      payload,
      sectionExtensions(sections, formData),
    ));
  } catch (err) {
    // Issue #3642 — first, before any refusal is told apart, so every refusal passes here: keep
    // what the buyer chose, so that "Try again" reopens checkout as they left it. Never in the URL.
    // `resolved` holds the addresses placement had resolved, a newly created one included.
    await keepCheckoutDraft(session, formData, resolved, ctx, locale);
    // Feature 036 (US4) — placement failed: the transaction rolled back, so the
    // cart is intact. Send the buyer to the Failure Page with a reason-specific
    // message and a "Try again" button (rather than re-rendering checkout).
    // Issue #745 — the reason travels as a code, never the backend's sentence:
    // the failure page words it, and reads a code it does not know as its
    // generic failure. A refusal for changed cart prices (`CART_PRICE_CHANGED`)
    // says so, and the cart the buyer goes back to already holds the current
    // prices.
    // Issue #791 — a minimum or credit-limit refusal also carries its figures, as typed values.
    if (err instanceof StorefrontApiError && err.code === 'ORDER_CURRENCY_MISMATCH') {
      const mismatch = classifyCurrencyMismatch(err.details);
      if (mismatch) return await localeRedirect(currencyMismatchFailureHref(mismatch));
    }
    if (err instanceof StorefrontApiError && err.code === 'ORDER_COUPON_REMOVED') {
      const removed = classifyCouponRemoved(err.details);
      if (removed) {
        await setRemovedCouponFlash(removed.code);
        return await localeRedirect(couponRemovedFailureHref(removed));
      }
    }
    // Issue #3654 — the order costs more than the summary showed: back to the summary, which now
    // shows the new total. The order goes again only when the buyer presses the button.
    if (err instanceof StorefrontApiError && err.code === 'ORDER_TOTAL_INCREASED') {
      return await localeRedirect(`/checkout?error=${CHECKOUT_ERRORS.failureCode(err, 'PLACE_FAILED')}${errorFiguresQuery(err)}`);
    }
    // Issue #2681 — a present section words its own module's refusal codes.
    const placement = placementErrors(sections);
    return await localeRedirect(
      `/checkout/failure?reason=${placement.failureCode(err, 'PLACE_FAILED')}${errorFiguresQuery(err)}`,
    );
  }
  // Issue #3642 — the order exists, so what a refusal kept is done with. Best effort: a draft left
  // behind belongs to a cart that is gone, which checkout ignores, and expires within the hour.
  await settledWithin(DRAFT_WAIT_MS, clearCheckoutDraft(session), undefined);
  // Issue #2681 — every section's work after the order, three seconds at most together, before the
  // buyer leaves for a gateway. It cannot refuse: the order stands.
  await runAfterPlaced(
    sections.filter((section) => !dropped.has(sectionModule(section))),
    formData,
    order.id,
    { session, ctx, modules, locale },
  );
  // Feature 036 — a gateway method returns a redirect next-action; send the
  // buyer to the gateway. Otherwise land on the Success Page, which shows the
  // customer-facing business Order ID.
  if (order.nextAction?.kind === 'redirect_to_gateway') {
    return await localeRedirect(order.nextAction.url);
  }
  // Four more redirects used to stand here, one per gateway whose adapter
  // settles on a step of this platform's own rather than on a hosted page —
  // `/checkout/pay?id=…&gateway=…`. That step and the forms it routed between
  // leave with `specs/134-paid-module-extraction/` T041 (ruling O-1(b)), so the
  // free storefront knows one gateway handover: the `redirect_to_gateway` next
  // action above, which is `orders`' own contract and names no vendor. A shop
  // that copies an inline gateway's fragment in re-adds its hop here.
  return await localeRedirect(`/checkout/success?id=${order.id}`);
}

/**
 * Issue #3642 — keep the checkout choices after a refused placement. Best effort: whatever fails
 * here, the refusal still redirects. The cart and the method lists are read again on the server,
 * so the labels are the methods' own names, not anything the form sent.
 */
async function keepCheckoutDraft(
  session: string,
  formData: FormData,
  resolved: ResolvedCheckoutAddresses,
  ctx: Awaited<ReturnType<typeof getServerContext>>['ctx'],
  locale: string,
): Promise<void> {
  await settledWithin(DRAFT_WAIT_MS, writeDraft(), undefined);

  async function writeDraft(): Promise<void> {
    const cartResult = await getCart(await readJar(), ctx);
    // No cart to name, nothing checkout could restore the draft against.
    if (cartResult === CART_UNAVAILABLE || !cartResult.cart.id) return;
    const cartId = cartResult.cart.id;
    const payerOrganizationId = ((formData.get('payerOrganizationId') as string | null) ?? '').trim();
    const [deliveryMethods, paymentMethods, payers] = await Promise.all([
      listDeliveryMethods(ctx),
      payerOrganizationId ? listPaymentMethodsForPayer(session, ctx, payerOrganizationId) : listPaymentMethods(ctx),
      // The payer's name, for checkout to name it should it be gone.
      payerOrganizationId ? listCheckoutPayers(session, ctx).catch(() => []) : Promise.resolve([]),
    ]);
    await writeCheckoutDraft(session, checkoutDraftFromForm(formData, {
      cartId,
      deliveryMethods,
      paymentMethods,
      payers,
      locale,
      resolved,
    }));
  }
}

/**
 * Feature 036 (US3) — apply (or replace) a coupon on the cart, or remove it, and re-render
 * checkout so the summary reflects it before the order is placed. The cart is the source of
 * truth `placeOrder` reads.
 *
 * Issue #1250 — the action belongs to the coupon's own form and answers a state rather than
 * redirecting: a redirect re-rendered checkout from scratch and the checkout form lost what the
 * buyer had entered. `revalidatePath` makes the same response carry the re-rendered page, so the
 * totals change and the checkout form is reconciled, not replaced. A rejected code answers its
 * reason worded in the page language (issue #745: a code is mapped, never echoed); totals stay
 * unchanged.
 */
async function couponAction(
  prev: CouponActionState | null,
  formData: FormData,
): Promise<CouponActionState> {
  'use server';
  const jar = await readJar();
  if (!jar.session && !jar.anon) return await localeRedirect('/login?next=/checkout');
  const cartRevision = prev?.cartRevision ?? 0;
  const unchanged = cartRevision ? { cartRevision } : {};
  const code = ((formData.get('couponCode') as string | null) ?? '').trim();
  if (formData.get('couponIntent') === 'remove') {
    await clearCartCoupon(jar);
    revalidatePath('/checkout');
    return { outcome: 'removed', code: '', message: null, cartRevision: cartRevision + 1 };
  }
  if (!code) return { outcome: 'idle', code: '', message: null, ...unchanged };
  const result = await applyCartCoupon(jar, code);
  if (result.outcome === 'rejected') {
    const { locale } = await getServerContext();
    return { outcome: 'rejected', code, message: couponRejectionMessage(result.reason, locale), ...unchanged };
  }
  revalidatePath('/checkout');
  return { outcome: 'applied', code, message: null, cartRevision: cartRevision + 1 };
}

/** Map the typed coupon-rejection reasons to a localized buyer message. */
function couponRejectionMessage(reason: string, locale: string): string {
  const t = tForLocale(locale);
  switch (reason) {
    case 'invalid_code':
    case 'coupon_format_invalid':
      return t('commerce.cart.coupon.rejected.invalidCode');
    case 'expired':
      return t('commerce.checkout.coupon.expired');
    case 'below_min_spend':
      return t('commerce.checkout.coupon.belowMinSpend');
    case 'usage_limit_reached':
      return t('commerce.cart.coupon.rejected.usageLimitReached');
    case 'wrong_channel':
    case 'wrong_customer_group':
    case 'wrong_organization':
      return t('commerce.checkout.coupon.notAvailable');
    default:
      return t('commerce.checkout.coupon.generic');
  }
}
