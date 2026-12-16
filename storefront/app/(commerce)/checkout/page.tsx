import type { ReactNode } from 'react';
import { getSessionCookie, getAnonCartCookie, setAnonCartCookie } from '../../../lib/session';
import {
  CART_UNAVAILABLE,
  getCart,
  applyCartCoupon,
  clearCartCoupon,
  type CartCookieJar,
  type CartSummary,
} from '../../../lib/api/cart';
import { listAddresses, createAddress } from '../../../lib/api/organization';
import { listDeliveryMethods, listPaymentMethods, listPaymentMethodsForPayer } from '../../../lib/api/methods';
import { listCheckoutPayers } from '../../../lib/api/related-payers';
import {
  CheckoutPayerScope,
  PayerAwarePaymentMethods,
  PayerSelector,
  PayerTotals,
  type PayerTotalsInput,
  type PayerTotalsResult,
} from '../../../components/checkout/CheckoutPayer';
import { CheckoutForm } from '../../../components/checkout/CheckoutForm';
import { listCountries } from '../../../lib/api/dictionary';
import { placeOrder, previewOrderTotal, type QuoteCommitmentRefusal } from '../../../lib/api/orders';
import { BelowMinimumSummary } from '../../../components/checkout/BelowMinimumSummary';
import {
  canPlaceOrder,
  checkoutBelowMinimumRows,
  type CheckoutBelowMinimumLine,
} from '../../../lib/cartMinimum';
import { getMyCreditLimit } from '../../../lib/api/credit-limit';
import { getResolvedQuickOrderDefaults } from '../../../lib/api/quick-order';
import { CreditLimitWidget } from '../../../components/CreditLimitWidget';
import { ShippingMethods } from '../../../components/checkout/ShippingMethods';
import { AddressSection } from '../../../components/checkout/AddressSection';
import { isPersonalOrganization } from '../../../lib/account/organization-area';
import { PlaceOrderButton } from '../../../components/checkout/PlaceOrderButton';
import { QuoteValidityNotice } from '../../../components/checkout/QuoteValidityNotice';
import { blockTitle, placeOrderBlock } from '../../../lib/checkout/place-order-gate';
import {
  payerSelectablePaymentMethods,
  selectablePaymentMethods,
} from '../../../lib/checkout/payment-method-eligibility';
import { tForLocale } from '../../../lib/i18n/messages';
import { format } from '../../../lib/i18n/format';
import { formatCount } from '../../../lib/orderMinimum';
import {
  CouponField,
  CouponScope,
  type CouponActionState,
} from '../../../components/checkout/CouponField';
import { revalidatePath } from 'next/cache';
import { getServerContext } from '../../../lib/server-context';
import { formatMoney } from '../../../lib/i18n/money';
import { OrganizationModerationBanner } from '../../../components/OrganizationModerationBanner';
import { StorefrontApiError } from '../../../lib/api/client';
import { CHECKOUT_ERRORS } from '../../../lib/commerce-errors';
import { errorFiguresQuery } from '../../../lib/url-error-figures';
import { getMe } from '../../../lib/api/account';
import { BeginCheckoutTracker } from '../../../components/analytics/EcommerceTrackers';
import {
  shippingAdapterDataFromFormData,
  ensureShippingAdapterDataOnFormData,
} from '../../../lib/checkout/shipping-adapter-data';
import type { Metadata } from 'next';
import { lineAmountHalfUp, organizationCompanyTaxId } from '@endora-commerce/contracts';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { LocalizedLink } from '../../../lib/i18n/localized-link';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export const metadata: Metadata = { robots: { index: false, follow: false } };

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

export default async function CheckoutPage(_props: {
  /**
   * Issue #745 — no `error`: no checkout action redirects here with one (placement refusals go
   * to `/checkout/failure`), so whatever a link puts there is not read. Issue #1250 — nor
   * `couponError`: the coupon action answers its refusal as state rather than a redirect.
   */
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/checkout');

  const jar: CartCookieJar = await readJar();
  // Feature 036 (T039) — resolve the active locale so checkout components
  // can render their copy in PL/EN.
  const { locale, ctx, modules } = await getServerContext();

  let loaded: [
    Awaited<ReturnType<typeof getCart>>,
    Awaited<ReturnType<typeof listAddresses>>,
    Awaited<ReturnType<typeof listDeliveryMethods>>,
    Awaited<ReturnType<typeof listPaymentMethods>>,
    Awaited<ReturnType<typeof getMyCreditLimit>> | null,
    Awaited<ReturnType<typeof getMe>> | null,
    Awaited<ReturnType<typeof getResolvedQuickOrderDefaults>> | null,
    Awaited<ReturnType<typeof listCountries>>,
  ];
  try {
    loaded = await Promise.all([
      getCart(jar),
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
  ] = loaded;
  // `carts` is not present (issue #132). There is nothing to check out, and the
  // cart page owns the copy that says so — sending the buyer there is one
  // absence explained in one place rather than two.
  if (cartResult === CART_UNAVAILABLE) return await localeRedirect('/cart');
  if (cartResult.newAnonCookie) await setAnonCartCookie(cartResult.newAnonCookie);
  const cart = cartResult.cart;
  const mixedCurrencies = new Set(cart.items.map((item) => item.unitPrice.currency)).size > 1;
  const canTransact = me?.organization?.canTransact ?? true;
  const creditAvailable = creditLimit?.availableAmount ?? 0;
  const cartTotal = cart.subtotal.amount;
  // Which methods this buyer may actually pick — inactive rows dropped, and the
  // credit-limit method(s) hidden from an organization with no grant or too
  // little of one. Extracted so the rule is assertable and so the Place Order
  // gate below can count what checkout really offers rather than what the
  // catalogue returned; see `lib/checkout/payment-method-eligibility.ts`.
  const paymentMethods = selectablePaymentMethods(paymentMethodsRaw, {
    creditAvailable: creditLimit ? creditAvailable : null,
    cartTotal,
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
      cartTotal,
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

  // Feature 155 (FR-013, FR-036, FR-037) — the basket lines placement will refuse. The
  // checkout preview is the authority here: it confirms a quote source is still valid before
  // honouring a quote line's exemption, which the cart view takes at face value. It needs a
  // delivery and a payment method, so it is asked with the ones the page preselects; the lines
  // do not depend on which. A preview that cannot be read falls back to the cart view's own
  // flags — advisory either way, since placement binds (contract §8).
  //
  // Issue #167 — the same preview says whether the basket is priced at a quote placement will no
  // longer honour (its validity ended, or it no longer applies). The cart view cannot tell: it
  // has no word of the quote's state. Without a preview there is no verdict, and placement's own
  // refusal reaches the buyer on the failure page in their language.
  const { belowMinimumLines, quoteCommitmentRefusal, currencyMismatch } = await readCheckoutVerdict({
    session,
    ctx,
    cart,
    deliveryMethodId: preselectedId(deliveryMethods, defaults?.deliveryMethodId ?? null),
    paymentMethodId: preselectedId(paymentMethods, defaults?.paymentMethodId ?? null),
  });
  const belowMinimumRows = checkoutBelowMinimumRows(belowMinimumLines, cart.items, locale);
  const placeOrderBlockReason = placeOrderBlock({
    canTransact,
    deliveryMethodCount: mixedCurrencies || currencyMismatch ? 0 : deliveryMethods.length,
    paymentMethodCount: paymentMethods.length,
    belowMinimum: !canPlaceOrder({ belowMinimumLines }),
    quoteEnded: quoteCommitmentRefusal !== null,
  });

  // Feature 036 (US2) — the buyer may pick a saved address or enter a new one,
  // so an empty saved-address book no longer blocks checkout.
  const deliveryAddrs = addresses.filter((a) => a.kind === 'delivery');
  const billingAddrs = addresses.filter((a) => a.kind === 'billing');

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
      <QuoteValidityNotice
        id={QUOTE_ENDED_NOTICE_ID}
        refusal={quoteCommitmentRefusal}
        locale={locale}
        quoteRequestsPresent={modules.isPresent('quote_requests')}
      />
      <BelowMinimumSummary id={BELOW_MINIMUM_SUMMARY_ID} rows={belowMinimumRows} locale={locale} />
      {mixedCurrencies || currencyMismatch || deliveryMethods.length === 0 ? (
        <p role="alert" className="b2b-auth__hint">
          {tr(mixedCurrencies ? 'commerce.checkout.currencyMixed' : currencyMismatch
            ? 'commerce.checkout.currencyPreviewMismatch' : 'commerce.checkout.currencyNoDelivery')}
        </p>
      ) : null}

      {/* Issue #1250 — the coupon form sits after the checkout form, not inside it. */}
      <CouponScope action={couponAction}>
        <CheckoutForm action={submitAction} className="b2b-auth__form">
          <CheckoutPayerScope payers={payers} initialPayerId={fixedPayerId} fixed={fixedPayerId !== null}>
          <PayerSelector
            locale={locale}
            organizationName={me?.organization?.legalName || me?.organization?.name || null}
          />
          <AddressSection
            deliveryAddresses={deliveryAddrs}
            billingAddresses={billingAddrs}
            locale={locale}
            personalOrganization={isPersonalOrganization(me?.organization ?? null)}
            countries={countries}
            preferredShippingAddressId={defaults?.shippingAddressId ?? null}
            preferredBillingAddressId={defaults?.billingAddressId ?? null}
            organizationName={me?.organization?.legalName || me?.organization?.name || null}
            // A personal Organization's tax id is a placeholder, never a default (#757, #767).
            organizationTaxId={me?.organization ? organizationCompanyTaxId(me.organization) : null}
          />

          <ShippingMethods
            methods={deliveryMethods}
            preferredId={defaults?.deliveryMethodId ?? null}
            locale={locale}
          />

          <PayerAwarePaymentMethods
            methods={paymentMethods}
            methodsByPayer={methodsByPayer}
            currency={cart.subtotal.currency}
            preferredId={defaults?.paymentMethodId ?? null}
            locale={locale}
          />
          <PayerTotals action={payerTotalsAction} locale={locale} />
          </CheckoutPayerScope>

          <CouponField applied={cart.discount ?? null} locale={locale} />
          <div className="b2b-auth__field">
            <label htmlFor="note">{tr('commerce.checkout.note')}</label>
            <textarea id="note" name="customerNote" rows={3} maxLength={4000} placeholder=" " />
          </div>

          {creditLimit && !mixedCurrencies && !currencyMismatch ? (
            <div className="mt-[16px]">
              <CreditLimitWidget limit={creditLimit} locale={locale} />
              {creditAvailable < cartTotal ? (
                <p className="b2b-auth__hint">
                  {format(tr('commerce.checkout.creditExceeded'), {
                    total: formatMoney(cartTotal, cart.subtotal.currency, locale),
                  })}
                </p>
              ) : null}
            </div>
          ) : null}

          <h3>{tr('commerce.checkout.review')}</h3>
          <table className="b2b-account__table">
            <tbody>
              {cart.items.map((it) => (
                <tr key={it.id}>
                  <td style={{ fontFamily: 'var(--font-sans)' }}>
                    {/* Feature 043 — `displayName` carries the packaging-unit
                        suffix (e.g. "… (Paleta)"); prefer it over the bare
                        `productName`. Surface the SKU beneath for buyer
                        reference, matching the cart line. */}
                    <div>{it.displayName || it.productName || it.productId}</div>
                    {it.productSku ? (
                      <div className="font-mono text-[11px] uppercase text-muted">
                        {it.productSku}
                      </div>
                    ) : null}
                  </td>
                  <td className="text-right">
                    {format(tr('commerce.checkout.quantity'), { count: formatCount(it.quantity, locale) })}
                  </td>
                  <td className="text-right">
                    {formatMoney(Number(lineAmountHalfUp(it.unitPrice.amount, it.quantity)), it.unitPrice.currency, locale)}
                  </td>
                </tr>
              ))}
              {!mixedCurrencies && !currencyMismatch ? <tr>
                <th colSpan={2} scope="row" className="text-right">{tr('commerce.common.subtotal')}</th>
                <th className="text-right">{formatMoney(cart.subtotal.amount, cart.subtotal.currency, locale)}</th>
              </tr> : null}
              {!mixedCurrencies && !currencyMismatch && cart.discount ? (
                <tr>
                  <th colSpan={2} scope="row" className="text-right">
                    {cart.discount.code
                      ? format(tr('commerce.common.discountWithCode'), { code: cart.discount.code })
                      : tr('commerce.common.discount')}
                  </th>
                  <th className="text-right">
                    −{formatMoney(cart.discount.amount, cart.discount.currency, locale)}
                  </th>
                </tr>
              ) : null}
              {/* Issue #853: the review sums net amounts, so its last row is the
                  net total, not what the buyer pays. VAT and gross are a design task. */}
              {!mixedCurrencies && !currencyMismatch && cart.grandTotal ? (
                <tr>
                  <th colSpan={2} scope="row" className="text-right">
                    <strong>{tr('commerce.checkout.netTotal')}</strong>
                  </th>
                  <th className="text-right">
                    <strong>
                      {formatMoney(cart.grandTotal.amount, cart.grandTotal.currency, locale)}
                    </strong>
                  </th>
                </tr>
              ) : null}
            </tbody>
          </table>

          <div className="b2b-auth__actions items-center justify-between">
            <LocalizedLink
              href="/cart"
              className="inline-flex items-center gap-2 rounded-sm border border-line bg-surface px-[16px] py-[10px] font-medium text-fg-soft transition-[background-color,border-color,color] duration-150 hover:border-line-strong hover:bg-surface-alt hover:text-[color:var(--ink-900)]"
            >
              ← {tr('commerce.checkout.backToCart')}
            </LocalizedLink>
            <PlaceOrderButton
              blocked={placeOrderBlockReason}
              label={tr('commerce.checkout.placeOrder')}
              pendingLabel={tr('commerce.checkout.placingOrder')}
              title={blockTitle(placeOrderBlockReason, tr, me?.organization?.moderationMessage ?? null)}
              describedBy={
                placeOrderBlockReason === 'below-minimum'
                  ? BELOW_MINIMUM_SUMMARY_ID
                  : placeOrderBlockReason === 'quote-ended'
                    ? QUOTE_ENDED_NOTICE_ID
                    : undefined
              }
            />
          </div>
        </CheckoutForm>
      </CouponScope>
    </div>
  );
}

const BELOW_MINIMUM_SUMMARY_ID = 'checkout-below-minimum';
const QUOTE_ENDED_NOTICE_ID = 'checkout-quote-ended';

/** The method the checkout section preselects: the buyer's default when offered, else the first. */
function preselectedId(methods: ReadonlyArray<{ id: string }>, preferredId: string | null): string | null {
  if (preferredId !== null && methods.some((m) => m.id === preferredId)) return preferredId;
  return methods[0]?.id ?? null;
}

/**
 * Feature 155 — the preview's `belowMinimumLines`, or the cart view's own flags when the
 * preview cannot be asked (no method to ask it with) or does not answer. Issue #167 — and the
 * preview's `quoteCommitmentRefusal`, `null` without a preview.
 */
async function readCheckoutVerdict(input: {
  session: string;
  ctx: Awaited<ReturnType<typeof getServerContext>>['ctx'];
  cart: CartSummary;
  deliveryMethodId: string | null;
  paymentMethodId: string | null;
}): Promise<{
  belowMinimumLines: CheckoutBelowMinimumLine[];
  quoteCommitmentRefusal: QuoteCommitmentRefusal | null;
  currencyMismatch: boolean;
}> {
  let currencyMismatch = false;
  if (input.deliveryMethodId !== null && input.paymentMethodId !== null) {
    // `specs/182-related-payers/` FR-117 — a cart bought for a payer on its terms is previewed
    // naming that payer, as placement will be.
    const fixedPayer = input.cart.buyingFor?.terms === 'payer' ? input.cart.buyingFor.organizationId : null;
    const preview = await previewOrderTotal(
      input.session,
      {
        deliveryMethodId: input.deliveryMethodId,
        paymentMethodId: input.paymentMethodId,
        ...(fixedPayer ? { payerOrganizationId: fixedPayer } : {}),
      },
      input.ctx,
    ).catch((error: unknown) => {
      currencyMismatch = error instanceof StorefrontApiError && error.code === 'ORDER_CURRENCY_MISMATCH';
      return null;
    });
    if (preview !== null) {
      return {
        belowMinimumLines: preview.belowMinimumLines ?? [],
        quoteCommitmentRefusal: preview.quoteCommitmentRefusal ?? null,
        currencyMismatch: false,
      };
    }
  }
  const lines: CheckoutBelowMinimumLine[] = [];
  for (const item of input.cart.items) {
    if (item.unavailable === true) {
      lines.push({ cartItemId: item.id, productId: item.productId, kind: 'product_unavailable' });
    } else if (item.belowMinimum) {
      lines.push({
        cartItemId: item.id,
        productId: item.productId,
        kind: item.belowMinimum.kind,
        minimum: item.belowMinimum.minimum,
        ...(item.belowMinimum.packagingUnitName !== undefined
          ? { packagingUnitName: item.belowMinimum.packagingUnitName }
          : {}),
      });
    }
  }
  return { belowMinimumLines: lines, quoteCommitmentRefusal: null, currencyMismatch };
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
  // `specs/182-related-payers/` — with a payer, billing is one of the payer's addresses and
  // the company data is the payer's: no override is sent (FR-061, FR-062).
  const payerOrganizationId = field('payerOrganizationId');
  const billingAddressId = payerOrganizationId
    ? field('payerBillingAddressId')
    : formData.get('billingSameAsShipping') != null
      ? deliveryAddressId
      : await resolveAddress('billing', 'billing');
  const billingCompanyName = payerOrganizationId ? '' : field('billingCompanyName');
  const billingTaxId = payerOrganizationId ? '' : field('billingTaxId');
  const deliveryPointProvider = field('deliveryPointProvider');
  const deliveryPointId = field('deliveryPointId');
  const deliveryPointMethodId = field('deliveryPointMethodId');
  const deliveryPointLabel = field('deliveryPointLabel');
  const deliveryPointAddress = field('deliveryPointAddress');
  const selectedDeliveryMethodId = (formData.get('deliveryMethodId') as string) ?? '';
  // Feature 068 — a delivery adapter's own fields, via shippingAdapterData.
  ensureShippingAdapterDataOnFormData(formData);
  const shippingAdapterData = shippingAdapterDataFromFormData(formData);
  return {
    deliveryAddressId,
    billingAddressId,
    deliveryMethodId: selectedDeliveryMethodId,
    paymentMethodId: (formData.get('paymentMethodId') as string) ?? '',
    ...(payerOrganizationId ? { payerOrganizationId } : {}),
    ...(promo ? { promotionCode: promo } : {}),
    ...(note ? { customerNote: note } : {}),
    ...(billingCompanyName ? { billingCompanyName } : {}),
    ...(billingTaxId ? { billingTaxId } : {}),
    ...(deliveryPointProvider &&
    deliveryPointId &&
    deliveryPointMethodId &&
    deliveryPointMethodId === selectedDeliveryMethodId
      ? {
          deliveryPoint: {
            provider: deliveryPointProvider,
            pointId: deliveryPointId,
            ...(deliveryPointLabel ? { label: deliveryPointLabel } : {}),
            ...(deliveryPointAddress ? { address: deliveryPointAddress } : {}),
          },
        }
      : {}),
    ...(shippingAdapterData ? { shippingAdapterData } : {}),
  };
}

async function submitAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/checkout');

  const { ctx } = await getServerContext();
  let order;
  try {
    // The action's own request carries the channel the buyer is shopping, and
    // the placement has to be told: see `placeOrder`.
    order = await placeOrder(session, await buildPlaceOrderPayload(session, formData), ctx);
  } catch (err) {
    // Feature 036 (US4) — placement failed: the transaction rolled back, so the
    // cart is intact. Send the buyer to the Failure Page with a reason-specific
    // message and a "Try again" button (rather than re-rendering checkout).
    // Issue #745 — the reason travels as a code, never the backend's sentence:
    // the failure page words it, and reads a code it does not know as its
    // generic failure. A refusal for changed cart prices (`CART_PRICE_CHANGED`)
    // says so, and the cart the buyer goes back to already holds the current
    // prices.
    // Issue #791 — a minimum or credit-limit refusal also carries its figures, as typed values.
    return await localeRedirect(
      `/checkout/failure?reason=${CHECKOUT_ERRORS.failureCode(err, 'PLACE_FAILED')}${errorFiguresQuery(err)}`,
    );
  }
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
/**
 * `specs/182-related-payers/` RP-16 (b), FR-064 — the totals for a chosen payer: the existing
 * order preview asked with the payer, so the figures shown are the ones placement writes. A
 * refused or failed preview answers `null`, which the page shows as "could not be computed";
 * placement still refuses what the preview would have.
 */
async function payerTotalsAction(input: PayerTotalsInput): Promise<PayerTotalsResult | null> {
  'use server';
  const session = await getSessionCookie();
  if (!session || !input.deliveryMethodId || !input.paymentMethodId) return null;
  const { ctx } = await getServerContext();
  const preview = await previewOrderTotal(
    session,
    {
      deliveryMethodId: input.deliveryMethodId,
      paymentMethodId: input.paymentMethodId,
      payerOrganizationId: input.payerOrganizationId,
      ...(input.billingAddressId ? { billingAddressId: input.billingAddressId } : {}),
    },
    ctx,
  ).catch(() => null);
  if (!preview) return null;
  return {
    subtotal: preview.subtotal,
    taxTotal: preview.taxTotal,
    deliveryTotal: preview.deliveryTotal,
    paymentSurcharge: preview.paymentSurcharge,
    discountTotal: preview.discountTotal,
    total: preview.total,
    currency: preview.currency,
  };
}

async function couponAction(
  _prev: CouponActionState | null,
  formData: FormData,
): Promise<CouponActionState> {
  'use server';
  const jar = await readJar();
  if (!jar.session && !jar.anon) return await localeRedirect('/login?next=/checkout');
  const code = ((formData.get('couponCode') as string | null) ?? '').trim();
  if (formData.get('couponIntent') === 'remove') {
    await clearCartCoupon(jar);
    revalidatePath('/checkout');
    return { outcome: 'removed', code: '', message: null };
  }
  if (!code) return { outcome: 'idle', code: '', message: null };
  const result = await applyCartCoupon(jar, code);
  if (result.outcome === 'rejected') {
    const { locale } = await getServerContext();
    return { outcome: 'rejected', code, message: couponRejectionMessage(result.reason, locale) };
  }
  revalidatePath('/checkout');
  return { outcome: 'applied', code, message: null };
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
    case 'wrong_channel':
    case 'wrong_customer_group':
    case 'wrong_organization':
      return t('commerce.checkout.coupon.notAvailable');
    default:
      return t('commerce.checkout.coupon.generic');
  }
}
