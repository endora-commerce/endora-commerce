import type { ReactNode } from 'react';
import {
  CART_UNAVAILABLE,
  getCart,
  getCartUpsells,
  removeCartItem,
  updateCartItem,
  touchCart,
  applyCartCoupon,
  clearCartCoupon,
  convertCartToQuoteRequest,
  submitCartForApproval,
  setCartBuyingFor,
  saveCartItemToShoppingList,
  type CartApprovalReturn,
  type CartCookieJar,
  type CartItem,
  type CartSummary,
} from '../../../lib/api/cart';
import { withReadTimeout } from '../../../lib/api/read-timeout';
import { listShoppingLists } from '../../../lib/api/shopping-lists';
import { getServerContext } from '../../../lib/server-context';
import {
  getAnonCartCookie,
  getSessionCookie,
  setAnonCartCookie,
} from '../../../lib/session';
import { couponRemovedText } from '../../../lib/checkout/coupon-removed';
import { StorefrontApiError } from '../../../lib/api/client';
import { OrganizationModerationBanner } from '../../../components/OrganizationModerationBanner';
import { CartLine, type CartLineViewModel } from '../../../components/CartLine';
import { CartTotals } from '../../../components/CartTotals';
import { cartTotalsStrings } from '../../../lib/cart-totals-strings';
import { UpsellStrip } from '../../../components/UpsellStrip';
import { linkedPriceLabels } from '../../../lib/linked-price';
import { CartCouponInput } from '../../../components/CartCouponInput';
import { CartConvertButtons } from '../../../components/CartConvertButtons';
import { CartDroppedLinesBanner } from '../../../components/CartDroppedLinesBanner';
import { CartApprovalBanner } from '../../../components/CartApprovalBanner';
import { CartPrimaryCta } from '../../../components/CartPrimaryCta';
import { CartBuyingFor, CartBuyingForNotice } from '../../../components/CartBuyingFor';
import { listCheckoutPayers } from '../../../lib/api/related-payers';
import { CartQuantityAutosave, type CartQuantitySaveResult } from '../../../components/CartQuantityAutosave';
import { getMe } from '../../../lib/api/account';
import { commerceAbilities, memberSession } from '../../../lib/commerce-permissions';
import { moduleActionPresence, withModulePresence } from '../../../lib/module-action-presence';
import { getProductDisplayMode, PRICING_UNAVAILABLE } from '../../../lib/api/pricing';
import { lineAmountHalfUp, type DisplayMode } from '@endora-commerce/contracts';
import type { Metadata } from 'next';
import { revalidatePath } from 'next/cache';
import {
  cartBlocksCheckout,
  cartLineDisplayName,
  cartLineEditError,
  cartLineEditErrorHref,
  parseCartQuantityEdit,
  refusalMinimum,
} from '../../../lib/cartMinimum';
import { CART_ERRORS } from '../../../lib/commerce-errors';
import { urlErrorText } from '../../../lib/url-error-figures';
import { readMoney, writeAmount, writeCurrency } from '../../../lib/url-typed-values';
import { droppedBelowMinimumReason } from '../../../lib/batchReport';
import { tForLocale } from '../../../lib/i18n/messages';
import { cartDiscounts } from '../../../lib/cart-discounts';
import { format } from '../../../lib/i18n/format';
import { shoppingListDisplayName } from '../../../lib/shopping-list-name';
import { formatMoney } from '../../../lib/i18n/money';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { LocalizedLink } from '../../../lib/i18n/localized-link';
import { OrderCurrencyNotice } from '../../../components/OrderCurrencyNotice';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('commerce.cart.heading'), robots: { index: false, follow: false } };
}

/**
 * Cart page — Industria-themed (feature 027 T045 / T046 / T059 / T074 / T096).
 *
 * Layout mirrors the Industria checkout step-0 in
 * `specs/b2b-platform-storefront-ui/project/industria-views-checkout.jsx`:
 * a two-column grid with the cart card on the left (lines + footer
 * actions) and a sticky `.cart-summary` aside on the right (totals +
 * coupon + delivery hint + checkout CTA).
 *
 * Touches `POST /api/v1/cart/touch` on mount (reactivates abandoned
 * carts per FR-002).
 */

export default async function CartPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    /** `specs/182-related-payers/` FR-113 — what the last *Paid by* (*Buying for*) switch changed. */
    buyingForRepriced?: string;
    buyingForUnpriced?: string;
    /** U4 — the line whose quantity edit `error` refuses; the sentence renders beside it. */
    errorItem?: string;
    /** U4 — what the buyer typed into that line, kept in its field. */
    typed?: string;
    /** Issue #745 — the minimum a refused edit of that line was below (a whole number). */
    min?: string;
    sku?: string;
    couponError?: string;
    /** Issue #791 — a decimal amount and an ISO 4217 code, read through `lib/url-typed-values.ts`. */
    couponShortfall?: string;
    couponShortfallCurrency?: string;
    /**
     * Issues #791, #832 — a credit-limit or order-minimum-value refusal's figures beside `error`
     * (`lib/url-error-figures.ts`).
     */
    available?: string;
    minValue?: string;
    subtotal?: string;
    total?: string;
    currency?: string;
    qrCreated?: string;
    /**
     * Issue #790 — the id of the list a line was saved to, never its name: the page reads the
     * name of the buyer's own list, and shows nothing for an id that is not one.
     */
    listAdded?: string;
    conversionDropped?: string;
  }>;
}): Promise<ReactNode> {
  const params = await searchParams;
  // Issue #791 — the coupon refusal's shortfall, read only when the amount and the code are in shape.
  const couponShortfall = readMoney(params.couponShortfall, params.couponShortfallCurrency);
  const jar = await readJar();

  // Activity bookkeeping — reactivates an abandoned cart. Never blocks
  // the render (the backend route is a 200/no-op when no cart exists). A write
  // the buyer is told nothing about, so the page may stop waiting for it.
  await withReadTimeout('/api/v1/cart/touch', () => touchCart(jar)).catch(() => undefined);

  const { locale, ctx, modules, currency, defaultCurrency } = await getServerContext();
  // Read in the page's language, which the line names and variant labels follow.
  const result = await getCart(jar, ctx);
  if (result === CART_UNAVAILABLE) {
    // `carts` is not present (issue #132). The page renders the absence rather
    // than a Next error page: an empty cart is a cart, and this is not one.
    const absentStrings = STRINGS(locale);
    return (
      <div className="mx-auto max-w-[1360px] px-[24px]">
        <Breadcrumbs strings={absentStrings.breadcrumbs} />
        <div className="rounded-md border border-line bg-surface px-[24px] py-[48px] text-center">
          <h1 className="m-0 mb-2 text-[22px] font-semibold text-fg">
            {absentStrings.unavailable.heading}
          </h1>
          <p className="m-0 mb-[18px] text-[14px] text-muted">
            {absentStrings.unavailable.body}
          </p>
          <LocalizedLink href="/catalog" className="btn btn--dark">
            {absentStrings.browseCatalog}
          </LocalizedLink>
        </div>
      </div>
    );
  }
  const cart = result.cart;
  const discounts = cartDiscounts(cart);

  const session = await getSessionCookie();
  const me = session
    ? await getMe(session).catch(() => null)
    : null;
  const canTransact = me?.organization?.canTransact ?? true;
  // `specs/170-organization-roles/` (FR-030, FR-047, FR-057) — what the
  // member's role lets them do here. A signed-out visitor (`me === null`)
  // keeps editing the guest basket (owner ruling PR-4). Whether the basket
  // must be sent for approval is not judged here at all: the backend answers
  // it in `primaryCta` from the role (issue #619, FR-031).
  // Issue #672 (Principle XVII item 5) — the conversion into a quote request and
  // save-to-list are offered only while their modules are present, too.
  const abilities = withModulePresence(commerceAbilities(memberSession(me)), moduleActionPresence(modules));
  // `specs/182-related-payers/` FR-110 — the payers this member may choose on the cart (RP-22:
  // *Paid by*), only while the module is present, the cart has lines and belongs to an
  // Organization (SC-007: nothing otherwise). An empty cart has no price to change.
  const buyingForPayers =
    session && me?.organization && modules.isPresent('related_payers') && cart.items.length > 0
      ? await listCheckoutPayers(session, ctx).catch(() => [])
      : [];

  // Resolve ONE price display mode for the whole cart so the net/gross
  // presentation matches the PDP and product cards. It is resolved for the
  // buyer in front of the page (issue #271): `ctx` carries their session, so
  // the endpoint walks the same Product → Category → Organization → Settings
  // chain the resolved price on the PDP walks, for the same viewer. Before
  // that, this call forwarded no credential and the endpoint answered as a
  // guest, so a signed-in buyer whose deployment sets the two `pricing.*` keys
  // differently read one convention here and the other on the product page.
  // Resolved from the first line's product; falls back to net when unreachable.
  //
  // Absent `price_lists` resolves to net too, and that is a decision rather than
  // a fallback (issue #124): a cart line carries the net price that was quoted
  // when it was added, which is a real figure, while a gross presentation would
  // have to be derived from a tax authority this deployment is not serving.
  // Showing what was quoted is honest; deriving a gross total from it would not
  // be.
  const resolvedDisplayMode =
    cart.items.length > 0 && cart.items[0]
      ? await getProductDisplayMode(cart.items[0].productId, ctx)
      : null;
  const displayMode: DisplayMode =
    resolvedDisplayMode && resolvedDisplayMode !== PRICING_UNAVAILABLE
      ? resolvedDisplayMode.displayMode
      : 'net_only';

  const upsells = cart.items.length > 0 ? await getCartUpsells(jar).catch(() => []) : [];

  const strings = STRINGS(locale);

  // Issue #3164 — an up-sell shows its gross in a basket that shows gross prices, at its own rate; where
  // it shows the net in a basket that shows gross prices too, it says so.
  const upsellLabels = linkedPriceLabels(displayMode, {
    net: tForLocale(locale)('commerce.common.net'),
    gross: tForLocale(locale)('commerce.common.gross'),
  });

  // Issue #790 — `?listAdded=` names a list by id; the banner reads the name of the buyer's own
  // list, so a crafted link cannot put text on the page. An id that is not one shows nothing.
  const listAddedName =
    params.listAdded && session
      ? await listShoppingLists(session)
          .then((lists) => lists.find((list) => list.id === params.listAdded))
          .then((list) => (list ? shoppingListDisplayName(list, tForLocale(locale)) : null))
          .catch(() => null)
      : null;

  // Issue #650 — the rejection of the buyer's previous basket. The rejection
  // closed that basket, so this one — empty or refilled since — cannot say it
  // itself; the answer carries it until the buyer sends a basket again.
  // Issue #755 — the rejected basket's lines are restored into this one: the
  // notice says so, and names the lines that could not be.
  const restored = (cart.previousRejection?.restoredLineCount ?? 0) > 0;
  const previousRejection = cart.previousRejection ? (
    <>
      <CartApprovalBanner
        approvalStatus="rejected_by_org_admin"
        primaryCta={cart.primaryCta}
        rejectedReason={cart.previousRejection.reason}
        submitForApprovalAction={submitForApprovalAction}
        strings={{
          ...strings.approvalBanner,
          rejected: (reason) => strings.previousRejection(reason, restored),
        }}
      />
      <CartDroppedLinesBanner droppedLines={cart.previousRejection.skippedLines ?? []} strings={strings.dropped} />
    </>
  ) : null;

  // Issue #3375 — the buyer changed organization: what came along from the cart of the old one.
  const movedCart = cart.previousOrganization ? (
    <>
      <div className="mb-3 rounded-md border border-line bg-surface-alt px-[14px] py-[10px] text-[13px] text-fg-soft" role="status">
        {strings.previousOrganization(cart.previousOrganization)}
      </div>
      <CartDroppedLinesBanner droppedLines={cart.previousOrganization.skippedLines} strings={strings.dropped} />
    </>
  ) : null;

  // Issue #745 — `?error=` is a code; one this page does not know reads as its generic failure.
  // Issue #791 — a minimum or credit-limit refusal names the figures beside it when they are in shape.
  const errorAlert = params.error ? (
    <div className="mb-3 rounded-md border border-[#fecaca] bg-[#fef2f2] px-[14px] py-[10px] text-[13px] text-[#b91c1c]" role="alert">
      {urlErrorText(CART_ERRORS, params.error, params, locale)}
    </div>
  ) : null;

  if (cart.items.length === 0) {
    // Issue #2615 — a refused one-click buy (and a first add to cart that failed) lands here with
    // the cart still empty; the buyer is told why, above the empty cart.
    return (
      <div className="mx-auto max-w-[1360px] px-[24px]">
        <Breadcrumbs strings={strings.breadcrumbs} />
        {errorAlert}
        {previousRejection}
        {movedCart}
        <div className="rounded-md border border-line bg-surface px-[24px] py-[48px] text-center">
          <h1 className="m-0 mb-2 text-[22px] font-semibold text-fg">{strings.heading}</h1>
          <p className="m-0 mb-[18px] text-[14px] text-muted">{strings.empty}</p>
          <LocalizedLink href="/catalog" className="btn btn--dark">
            {strings.browseCatalog}
          </LocalizedLink>
        </div>
      </div>
    );
  }

  const primaryCta = cart.primaryCta ?? (canTransact ? 'checkout' : 'blocked_by_organization');

  return (
    <div className="mx-auto max-w-[1360px] px-[24px] pt-[8px] pb-[64px]">
      <Breadcrumbs strings={strings.breadcrumbs} />
      <header className="mb-4 flex items-end justify-between gap-4">
        <div>
          <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em] text-fg">{strings.heading}</h1>
          <p className="mt-1 text-[13px] text-muted">
            {/* A line that cannot be ordered: nothing is ready for checkout yet. */}
            {strings.subheading(
              cart.items.length,
              primaryCta === 'checkout' && cartBlocksCheckout(cart) ? 'blocked_by_organization' : primaryCta,
            )}
          </p>
        </div>
      </header>

      <OrganizationModerationBanner
        status={me?.organization?.status}
        message={me?.organization?.moderationMessage ?? null}
        locale={locale}
      />

      {previousRejection}
      {movedCart}

      {/* Feature 027 — approval-state banner (US4). */}
      {cart.approvalStatus ? (
        <CartApprovalBanner
          approvalStatus={cart.approvalStatus}
          primaryCta={cart.primaryCta}
          rejectedReason={null}
          submitForApprovalAction={submitForApprovalAction}
          linesBlockedNote={cartBlocksCheckout(cart) ? tForLocale(locale)('cart.approvalBlocked') : null}
          strings={{
            ...strings.approvalBanner,
            // Changing an approved cart withdraws the approval; a role that may not change it is not warned.
            ...(abilities.editCart ? { approved: strings.approvedAndEditable } : {}),
            // Why a cart that was approved waits again, or must be sent again.
            ...(cart.approvalReturn
              ? { [cart.approvalReturn.cause === 'cart_changed' ? 'submissionRequired' : 'pending']: strings.approvalReturned(cart.approvalReturn) }
              : {}),
          }}
        />
      ) : null}
      {/* `specs/225-cart-approval-limit/` — up to what amount this buyer orders without asking. */}
      {cart.approvalLimit ? (
        <p className="mt-0 mb-3 text-[13px] text-muted">{strings.approvalLimit(cart.approvalLimit)}</p>
      ) : null}

      {/* Conversion-redirect banners */}
      {params.qrCreated ? (
        <div className="mb-3 rounded-md border border-[#bbf7d0] bg-[#ecfdf3] px-[14px] py-[10px] text-[13px] text-ok" role="status">
          {strings.banner.qrCreated}
        </div>
      ) : null}
      {listAddedName ? (
        <div className="mb-3 rounded-md border border-[#bbf7d0] bg-[#ecfdf3] px-[14px] py-[10px] text-[13px] text-ok" role="status">
          {strings.banner.listAdded(listAddedName)}
        </div>
      ) : null}
      {params.conversionDropped === '1' && (cart.droppedLines?.length ?? 0) > 0 ? (
        <CartDroppedLinesBanner
          droppedLines={(cart.droppedLines ?? []).map((d) => ({
            productId: d.productId,
            productName: d.productName,
            reason: d.reason,
            minimum: d.minimum,
            message: d.message,
          }))}
          strings={strings.dropped}
        />
      ) : null}

      {!abilities.editCart ? (
        // R-12 — the member would look for the stepper and the remove button; say why they are
        // not there, once, rather than leave the lines silently inert.
        <div className="mb-3 rounded-md border border-line bg-surface-alt px-[14px] py-[10px] text-[13px] text-fg-soft" role="note">
          {strings.readOnlyNote}
        </div>
      ) : null}

      <OrderCurrencyNotice place="cart" chosen={currency} channelDefault={defaultCurrency} locale={locale} className="mb-3" />

      {/* A refusal beside a line is shown there, not here. */}
      {cart.items.some((it) => cartLineEditError(params, it, locale) !== null) ? null : errorAlert}

      {/* Issue #1252 — a typed quantity saves itself, and the page's other actions wait for it. */}
      <CartQuantityAutosave strings={strings.autosave}>
        {/* `specs/182-related-payers/` FR-110, FR-113, FR-116 — *Paid by* (RP-22), above the lines it
            reprices: what the last switch changed, or why the cart left the payer's prices. Inside
            the autosave so a typed quantity is saved before the switch reprices the lines. */}
        <CartBuyingForNotice
          repriced={countParam(params.buyingForRepriced)}
          unpriced={countParam(params.buyingForUnpriced)}
          reset={cart.buyingForReset?.reason ?? null}
          locale={locale}
        />
        {abilities.editCart ? (
          <CartBuyingFor
            payers={buyingForPayers}
            current={cart.buyingFor?.organizationId ?? null}
            organizationName={me?.organization?.name ?? null}
            action={buyingForAction}
            locale={locale}
          />
        ) : null}
        <div className="grid grid-cols-[1fr_380px] items-start gap-8 max-[960px]:grid-cols-1">
          <div>
            <div className="overflow-hidden rounded-md border border-line bg-surface">
              <div className="flex items-center justify-between border-b border-line px-[22px] py-[18px]">
                <h2 className="m-0 text-[18px] font-semibold text-fg">{strings.cardHeading}</h2>
                <span className="font-mono text-[12px] text-muted">
                  {strings.itemCount(cart.items.length)}
                </span>
              </div>

              {cart.items.map((it) => (
                <CartLine
                  key={it.id}
                  line={toViewModel(it, locale)}
                  updateAction={updateAction}
                  saveQuantityAction={saveQuantityAction.bind(null, it.id, it.packagingUnitName ?? null)}
                  removeAction={removeAction}
                  saveToListAction={saveToListAction}
                  locale={locale}
                  displayMode={displayMode}
                  editError={cartLineEditError(params, it, locale)}
                  editable={abilities.editCart}
                  canSaveToList={abilities.editShoppingLists}
                  strings={strings.line}
                />
              ))}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-[22px] py-[18px]">
                <LocalizedLink href="/catalog" className="btn btn--ghost">
                  ← {strings.continueShopping}
                </LocalizedLink>
                {abilities.requestQuote ? (
                  <CartConvertButtons
                    disabled={cart.items.length === 0}
                    disabledReason={null}
                    convertToQrAction={convertToQrAction}
                    strings={strings.convertButtons}
                  />
                ) : null}
              </div>
            </div>

            <UpsellStrip upsells={upsells} locale={locale} strings={{ ...strings.upsells, ...upsellLabels }} />
          </div>

          <aside className="sticky top-[96px] rounded-md border border-line bg-surface p-[20px]">
            <h3 className="m-0 mb-[14px] text-[14px] font-semibold text-fg">{strings.summary.heading}</h3>

            <CartTotals
              subtotal={cart.subtotal}
              discount={discounts.total}
              grandTotal={cart.grandTotal ?? cart.subtotal}
              vat={cart.vat ?? null}
              itemCount={cart.items.length}
              locale={locale}
              displayMode={displayMode}
              strings={strings.totals}
            />

            {abilities.editCart ? (
              <CartCouponInput
                appliedCode={discounts.coupon?.code ?? null}
                appliedAmount={
                  discounts.coupon ? `−${formatMoney(discounts.coupon.amount, discounts.coupon.currency, locale)}` : null
                }
                promotion={
                  discounts.promotion
                    ? format(tForLocale(locale)('checkout.coupon.promotion'), {
                        amount: `−${formatMoney(discounts.promotion.amount, discounts.promotion.currency, locale)}`,
                      })
                    : null
                }
                droppedOnRead={cart.couponDroppedThisRead ?? null}
                applyError={
                  params.couponError
                    ? {
                        reason: params.couponError as
                          | 'invalid_code'
                          | 'expired'
                          | 'below_min_spend'
                          | 'wrong_channel'
                          | 'wrong_customer_group'
                          | 'wrong_organization'
                          | 'coupon_format_invalid'
                          | 'usage_limit_reached',
                        // Issue #791 — read only when both are in shape; otherwise the bare refusal.
                        ...(couponShortfall ? { shortfall: couponShortfall } : {}),
                      }
                    : null
                }
                applyAction={applyCouponAction}
                clearAction={clearCouponAction}
                strings={strings.coupon}
              />
            ) : null}

            <div className="mt-4">
              <CartPrimaryCta
                cta={primaryCta}
                authenticated={me !== null}
                canTransact={canTransact}
                moderationMessage={me?.organization?.moderationMessage ?? null}
                submitAction={submitForApprovalAction}
                linesBlockCheckout={cartBlocksCheckout(cart)}
                linesBlockedNote={tForLocale(locale)('cart.checkoutBlocked')}
                approvalBlockedNote={tForLocale(locale)('cart.approvalBlocked')}
                strings={strings.cta}
              />
            </div>

            <div className="mt-[14px] flex items-start gap-2 border-t border-line pt-[14px] text-[12px] text-muted [&_svg]:mt-[2px] [&_svg]:h-[14px] [&_svg]:w-[14px] [&_svg]:shrink-0 [&_svg]:text-ok">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
              {/* Issue #3291 — amounts shown with their VAT have no tax left to calculate. */}
              <span>{displayMode !== 'net_only' && cart.vat ? strings.deliveryNote : strings.taxesNote}</span>
            </div>
          </aside>
        </div>
      </CartQuantityAutosave>
    </div>
  );
}

/** Renders a Home / Cart breadcrumb above the main heading. */
function Breadcrumbs({
  strings,
}: {
  strings: { label: string; home: string; cart: string };
}): ReactNode {
  return (
    <nav
      aria-label={strings.label}
      style={{
        fontSize: 13,
        color: 'var(--ink-500)',
        margin: '8px 0 16px',
        display: 'flex',
        gap: 6,
      }}
    >
      <LocalizedLink href="/" style={{ color: 'inherit' }}>
        {strings.home}
      </LocalizedLink>
      <span aria-hidden="true">/</span>
      <span style={{ color: 'var(--ink-900)' }}>{strings.cart}</span>
    </nav>
  );
}

/** Maps a CartItem to the view-model the CartLine component expects. */
function toViewModel(it: CartItem, locale: string): CartLineViewModel {
  return {
    id: it.id,
    productId: it.productId,
    variantId: it.variantId,
    // Backend resolves `productName` from Product.name against the
    // request's Accept-Language. Feature 043 — prefer `displayName`, which
    // already appends the packaging-unit name (e.g. "… (Paleta)"). When
    // unknown (a deleted product, FR-037) fall back to the SKU, then to a
    // sentence — never to the raw product id.
    productName: cartLineDisplayName(it, locale),
    sku: it.variantSku ?? it.productSku ?? null,
    variantSku: it.variantSku ?? null,
    variantLabel: it.variantLabel ?? null,
    productSlug: it.productSlug ?? null,
    thumbnailUrl: it.productThumbnailUrl ?? null,
    quantity: it.quantity,
    unitPrice: it.unitPrice,
    lineTotal: it.lineTotal ?? {
      amount: Number(lineAmountHalfUp(it.unitPrice.amount, it.quantity)),
      currency: it.unitPrice.currency,
    },
    ...(it.unavailable !== undefined ? { unavailable: it.unavailable } : {}),
    ...(it.unavailableReason !== undefined ? { unavailableReason: it.unavailableReason } : {}),
    ...(it.orderableQuantity !== undefined ? { orderableQuantity: it.orderableQuantity } : {}),
    // Feature 155 — the input floor and the server's below-minimum verdict.
    packagingUnitName: it.packagingUnitName ?? null,
    minOrderQuantity: it.minOrderQuantity ?? null,
    belowMinimum: it.belowMinimum ?? null,
    // Issue #436 — the line's own rate and gross from the cart read.
    taxRate: it.taxRate ?? null,
    lineGross: it.lineGross ?? null,
  };
}

async function readJar(): Promise<CartCookieJar> {
  const session = await getSessionCookie();
  const anon = await getAnonCartCookie();
  return {
    ...(session ? { session } : {}),
    ...(anon ? { anon } : {}),
  };
}

async function updateAction(formData: FormData): Promise<void> {
  'use server';
  const itemId = (formData.get('itemId') as string) ?? '';
  // A stepper button posts `step`; the typed input and the one-step fix post `quantity`.
  const step = formData.get('step');
  const typed = formData.get('quantity');
  const edit = parseCartQuantityEdit({
    step: typeof step === 'string' ? step : null,
    quantity: typeof typed === 'string' ? typed : null,
  });
  const typedValue = step === null && typeof typed === 'string' ? typed : null;
  // The backend words its refusal (the minimum sentence) in the language it is asked in.
  const { ctx } = await getServerContext();
  if (edit.kind === 'invalid') return await localeRedirect(cartLineEditErrorHref(itemId, 'QUANTITY_INVALID', typedValue));
  try {
    // `quantity: 0` removes the line (FR-007, contract §2), whatever its minimum.
    const quantity = edit.kind === 'remove' ? 0 : edit.quantity;
    const result = await updateCartItem(await readJar(), itemId, quantity, ctx);
    if (result.newAnonCookie) await setAnonCartCookie(result.newAnonCookie);
  } catch (err) {
    // Issue #745 — a code travels, never the API's sentence; a minimum refusal also carries
    // the minimum, so the line can say it in the page's language.
    const code = CART_ERRORS.failureCode(err, 'UPDATE_FAILED');
    const minimum = err instanceof StorefrontApiError ? refusalMinimum(err.details) : null;
    return await localeRedirect(cartLineEditErrorHref(itemId, code, typedValue, minimum));
  }
  return await localeRedirect('/cart');
}

/**
 * Issue #1252 — the JS path of a line's quantity edit: the same validation, call and error
 * mapping as {@link updateAction}, answered rather than redirected, so the page keeps the
 * buyer's focus. Revalidating makes the action's answer carry the re-read page — totals, the
 * header's count — which the client applies in place. The refusal is worded here, in the request's
 * language, exactly as the redirect's `?error=` would have worded it beside the line.
 * `packagingUnitName` is bound by the page; it only words a minimum refusal.
 */
async function saveQuantityAction(
  itemId: string,
  packagingUnitName: string | null,
  typed: string,
): Promise<CartQuantitySaveResult> {
  'use server';
  const { ctx, locale } = await getServerContext();
  const refused = (code: string, minimum: number | null = null): CartQuantitySaveResult => {
    const error = cartLineEditError(
      { errorItem: itemId, error: code, ...(minimum !== null ? { min: String(minimum) } : {}) },
      { id: itemId, packagingUnitName },
      locale,
    );
    return { ok: false, message: error?.message ?? tForLocale(locale)('cart.line.updateFailed') };
  };
  const edit = parseCartQuantityEdit({ quantity: typeof typed === 'string' ? typed : null });
  if (edit.kind === 'invalid') return refused('QUANTITY_INVALID');
  try {
    // `quantity: 0` removes the line (FR-007, contract §2), whatever its minimum.
    const quantity = edit.kind === 'remove' ? 0 : edit.quantity;
    const result = await updateCartItem(await readJar(), itemId, quantity, ctx);
    if (result.newAnonCookie) await setAnonCartCookie(result.newAnonCookie);
  } catch (err) {
    const code = CART_ERRORS.failureCode(err, 'UPDATE_FAILED');
    const minimum = err instanceof StorefrontApiError ? refusalMinimum(err.details) : null;
    return refused(code, minimum);
  }
  revalidatePath('/cart');
  return { ok: true };
}

async function removeAction(formData: FormData): Promise<void> {
  'use server';
  const itemId = (formData.get('itemId') as string) ?? '';
  const { ctx } = await getServerContext();
  try {
    const result = await removeCartItem(await readJar(), itemId, ctx);
    if (result.newAnonCookie) await setAnonCartCookie(result.newAnonCookie);
  } catch (err) {
    return await localeRedirect(`/cart?error=${CART_ERRORS.failureCode(err, 'REMOVE_FAILED')}`);
  }
  return await localeRedirect('/cart');
}

async function saveToListAction(formData: FormData): Promise<void> {
  'use server';
  const itemId = (formData.get('itemId') as string) ?? '';
  const jar = await readJar();
  if (!jar.session) {
    return await localeRedirect('/cart?error=SIGN_IN_TO_SAVE');
  }
  const lists = await listShoppingLists(jar.session ?? '').catch(() => []);
  if (lists.length === 0) {
    return await localeRedirect('/cart?error=NO_SHOPPING_LIST');
  }
  const target = lists[0]!;
  // The redirects are taken outside the `try`: `redirect()` works by throwing, so one inside it
  // would be caught as the save's failure.
  try {
    await saveCartItemToShoppingList(jar, itemId, target.id);
  } catch (err) {
    return await localeRedirect(`/cart?error=${CART_ERRORS.failureCode(err, 'SAVE_TO_LIST_FAILED')}`);
  }
  return await localeRedirect(`/cart?listAdded=${encodeURIComponent(target.id)}`);
}

async function applyCouponAction(formData: FormData): Promise<void> {
  'use server';
  const code = ((formData.get('code') as string) ?? '').trim().toUpperCase();
  if (!code) return await localeRedirect('/cart?couponError=coupon_format_invalid');
  let result: Awaited<ReturnType<typeof applyCartCoupon>>;
  try {
    result = await applyCartCoupon(await readJar(), code);
  } catch (err) {
    return await localeRedirect(`/cart?error=${CART_ERRORS.failureCode(err, 'APPLY_COUPON_FAILED')}`);
  }
  // Outside the `try`: `redirect()` throws, and the handler above would read it as a failure.
  if (result.outcome === 'rejected') {
    const qs = new URLSearchParams({ couponError: result.reason });
    // Issue #791 — only a shortfall the page's reader accepts travels, both halves or neither.
    const amount = writeAmount(result.shortfall?.amount);
    const currency = writeCurrency(result.shortfall?.currency);
    if (amount !== null && currency !== null) {
      qs.set('couponShortfall', amount);
      qs.set('couponShortfallCurrency', currency);
    }
    return await localeRedirect(`/cart?${qs.toString()}`);
  }
  return await localeRedirect('/cart');
}

async function clearCouponAction(): Promise<void> {
  'use server';
  try {
    await clearCartCoupon(await readJar());
  } catch {
    // Idempotent — silent fall-through is the spec.
  }
  return await localeRedirect('/cart');
}

async function convertToQrAction(formData: FormData): Promise<void> {
  'use server';
  const note = ((formData.get('note') as string) ?? '').trim() || null;
  let slug: string;
  try {
    slug = (await convertCartToQuoteRequest(await readJar(), note, (await getServerContext()).ctx)).quoteRequestSlug;
  } catch (err) {
    return await localeRedirect(`/cart?error=${CART_ERRORS.failureCode(err, 'CONVERT_FAILED')}`);
  }
  return await localeRedirect(`/quote-requests/${slug}?from=cart`);
}

/** `specs/182-related-payers/` FR-110 — *Paid by* (RP-22; the spec's *Buying for*); the summary travels as two counts. */
async function buyingForAction(formData: FormData): Promise<void> {
  'use server';
  const raw = formData.get('payerOrganizationId');
  const payerOrganizationId = typeof raw === 'string' && raw !== '' ? raw : null;
  const { ctx } = await getServerContext();
  let summary: { repriced: number; unpriced: number };
  try {
    summary = await setCartBuyingFor(await readJar(), payerOrganizationId, ctx);
  } catch (err) {
    return await localeRedirect(`/cart?error=${CART_ERRORS.failureCode(err, 'BUYING_FOR_FAILED')}`);
  }
  const qs = new URLSearchParams({ buyingForRepriced: String(summary.repriced), buyingForUnpriced: String(summary.unpriced) });
  return await localeRedirect(`/cart?${qs.toString()}`);
}

/** A non-negative count from the query, or `null`. */
function countParam(value: string | undefined): number | null {
  if (value === undefined || !/^\d{1,4}$/.test(value)) return null;
  return Number(value);
}

async function submitForApprovalAction(): Promise<void> {
  'use server';
  // `ctx` carries the storefront's language: without it the backend worded its refusal
  // in its own default, whatever language the page was in (U4).
  const { ctx } = await getServerContext();
  try {
    await submitCartForApproval(await readJar(), ctx);
  } catch (err) {
    // Issue #745 — the refusal travels as its code (FR-039's minimum refusal among them) and
    // the page words it; anything it cannot name is this action's own sentence.
    return await localeRedirect(`/cart?error=${CART_ERRORS.failureCode(err, 'SUBMIT_FOR_APPROVAL_FAILED')}`);
  }
  return await localeRedirect('/cart');
}

/* === Inline locale string catalogue =================================== */

type CartPrimaryCtaState = NonNullable<CartSummary['primaryCta']>;

/** Why a cart that was approved is approved no longer; the coupon's sentence names its code beside these. */
const APPROVAL_RETURN_KEYS = {
  prices_updated: 'commerce.cart.approval.pricesUpdated',
  cart_changed: 'commerce.cart.approval.changed',
} as const;

/** Issue #751 — the cart subheading's plural base, per what the buyer can do next. */
const SUBHEADING_BY_CTA = {
  checkout: 'commerce.cart.subheading',
  submit_for_approval: 'commerce.cart.subheadingSubmit',
  awaiting_approval: 'commerce.cart.subheadingAwaiting',
  blocked_by_organization: 'commerce.cart.subheadingBlocked',
} as const satisfies Record<CartPrimaryCtaState, string>;

function STRINGS(locale: string): {
  heading: string;
  subheading: (n: number, primaryCta: CartPrimaryCtaState) => string;
  empty: string;
  /** Issue #132 — the `carts` module is absent; distinct from an empty cart. */
  unavailable: { heading: string; body: string };
  browseCatalog: string;
  cardHeading: string;
  itemCount: (n: number) => string;
  continueShopping: string;
  taxesNote: string;
  deliveryNote: string;
  breadcrumbs: { label: string; home: string; cart: string };
  summary: { heading: string };
  line: Parameters<typeof CartLine>[0]['strings'];
  autosave: Parameters<typeof CartQuantityAutosave>[0]['strings'];
  totals: Parameters<typeof CartTotals>[0]['strings'];
  coupon: Parameters<typeof CartCouponInput>[0]['strings'];
  convertButtons: Parameters<typeof CartConvertButtons>[0]['strings'];
  dropped: Parameters<typeof CartDroppedLinesBanner>[0]['strings'];
  approvalBanner: Parameters<typeof CartApprovalBanner>[0]['strings'];
  approvedAndEditable: string;
  approvalReturned: (why: CartApprovalReturn) => string;
  approvalLimit: (limit: { amount: number; currency: string }) => string;
  previousRejection: (reason: string | null, restored: boolean) => string;
  previousOrganization: (moved: NonNullable<CartSummary['previousOrganization']>) => string;
  readOnlyNote: string;
  upsells: Parameters<typeof UpsellStrip>[0]['strings'];
  banner: { qrCreated: string; listAdded: (listName: string) => string };
  cta: {
    checkout: string;
    submitForApproval: string;
    awaitingApproval: string;
    blockedByOrganization: string;
  };
} {
  const t = tForLocale(locale);
  return {
    heading: t('commerce.cart.heading'),
    // Issue #751 — "ready for checkout" only when it is: the subheading
    // follows the state `primaryCta` answers.
    subheading: (n: number, primaryCta: CartPrimaryCtaState) =>
      t.plural(SUBHEADING_BY_CTA[primaryCta], n),
    empty: t('commerce.cart.empty'),
    unavailable: {
      heading: t('commerce.cart.unavailable.heading'),
      body: t('commerce.cart.unavailable.body'),
    },
    browseCatalog: t('commerce.common.browseCatalog'),
    cardHeading: t('nav.cart'),
    itemCount: (n: number) => t.plural('lineGroups.summary.items', n),
    continueShopping: t('commerce.common.continueShopping'),
    taxesNote: t('commerce.cart.taxesNote'),
    deliveryNote: t('commerce.cart.deliveryNote'),
    breadcrumbs: { label: t('commerce.common.breadcrumb'), home: t('nav.home'), cart: t('nav.cart') },
    summary: { heading: t('commerce.common.summary') },
    line: {
      qtyLabel: t('common.quantity'),
      unitPriceLabel: t('commerce.cart.line.unitPrice'),
      lineTotalLabel: t('commerce.common.lineTotal'),
      removeLabel: t('commerce.common.remove'),
      saveToListLabel: t('commerce.cart.line.saveToList'),
      updateLabel: t('commerce.cart.line.update'),
      netSuffix: t('commerce.common.net'),
      grossSuffix: t('commerce.common.gross'),
      unavailable: {
        out_of_stock: t('commerce.cart.line.unavailable.outOfStock'),
        not_purchasable: t('commerce.cart.line.unavailable.notPurchasable'),
        no_price_in_customer_list: t('commerce.cart.line.unavailable.noPriceInCustomerList'),
        variant_required: t('commerce.cart.line.unavailable.variantRequired'),
        variant_unavailable: t('commerce.cart.line.unavailable.variantUnavailable'),
        no_variants: t('commerce.cart.line.unavailable.noVariants'),
        awaiting_seller: t('commerce.cart.line.unavailable.awaitingSeller'),
      },
    },
    autosave: {
      saving: t('commerce.cart.line.saving'),
      saved: t('commerce.cart.line.saved'),
      failed: t('cart.line.updateFailed'),
    },
    totals: cartTotalsStrings(t),
    coupon: {
      label: t('commerce.cart.coupon.label'),
      placeholder: t('commerce.cart.coupon.placeholder'),
      applyButton: t('checkout.coupon.apply'),
      clearButton: t('commerce.common.remove'),
      activeCode: () => t('commerce.cart.coupon.active'),
      autoDropped: (code: string, reason: string) => couponRemovedText({ code, reason }, t),
      rejectedReason: (reason: string, shortfall?: { amount: number; currency: string }) => {
        const labels: Record<string, string> = {
          invalid_code: t('commerce.cart.coupon.rejected.invalidCode'),
          expired: t('commerce.cart.coupon.rejected.expired'),
          below_min_spend: shortfall
            ? format(t('commerce.cart.coupon.rejected.belowMinSpendAmount'), {
                amount: formatMoney(shortfall.amount, shortfall.currency, locale),
              })
            : t('commerce.cart.coupon.rejected.belowMinSpend'),
          wrong_channel: t('commerce.cart.coupon.rejected.wrongChannel'),
          wrong_customer_group: t('commerce.cart.coupon.rejected.wrongCustomerGroup'),
          wrong_organization: t('commerce.cart.coupon.rejected.wrongOrganization'),
          coupon_format_invalid: t('commerce.cart.coupon.rejected.formatInvalid'),
          usage_limit_reached: t('commerce.cart.coupon.rejected.usageLimitReached'),
        };
        // `?couponError=` is the buyer's to edit: only a reason this page names is read (issue #745).
        return Object.hasOwn(labels, reason) ? labels[reason]! : t('commerce.cart.coupon.rejected.generic');
      },
    },
    convertButtons: {
      convertToQrLabel: t('commerce.cart.convert.label'),
      convertToQrHint: t('commerce.cart.convert.hint'),
    },
    dropped: {
      heading: t('commerce.cart.dropped.heading'),
      intro: t('commerce.cart.dropped.intro'),
      reasonNotPurchasable: t('commerce.cart.dropped.reason.notPurchasable'),
      reasonOutOfStock: t('commerce.cart.dropped.reason.outOfStock'),
      reasonNoPriceInCustomerList: t('commerce.cart.dropped.reason.noPriceInCustomerList'),
      reasonCompositeProduct: t('commerce.cart.dropped.reason.compositeProduct'),
      reasonVariantRequired: t('commerce.cart.dropped.reason.variantRequired'),
      reasonVariantUnavailable: t('commerce.cart.dropped.reason.variantUnavailable'),
      reasonRemovedByConversion: t('commerce.cart.dropped.reason.removedByConversion'),
      reasonBelowMinimum: (minimum: number | undefined) => droppedBelowMinimumReason(minimum, locale),
    },
    approvalBanner: {
      pending: t('commerce.cart.approval.pending'),
      approved: t('commerce.cart.approval.approved'),
      rejected: (reason: string | null) =>
        reason
          ? format(t('commerce.cart.approval.rejectedWithReason'), { reason })
          : t('commerce.cart.approval.rejected'),
      submissionRequired: t('commerce.cart.approval.submissionRequired'),
      submitButton: t('commerce.common.submitForApproval'),
    },
    approvedAndEditable: `${t('commerce.cart.approval.approved')} ${t('commerce.cart.approval.approvedChange')}`,
    approvalReturned: (why: CartApprovalReturn) =>
      why.cause === 'coupon_dropped'
        ? format(t('commerce.cart.approval.couponDropped'), { code: why.code })
        : t(APPROVAL_RETURN_KEYS[why.cause]),
    approvalLimit: (limit) =>
      format(t('commerce.cart.approval.limit'), { amount: formatMoney(limit.amount, limit.currency, locale) }),
    previousRejection: (reason: string | null, restored: boolean) =>
      [
        reason
          ? format(t('commerce.cart.approval.previousRejectedWithReason'), { reason })
          : t('commerce.cart.approval.previousRejected'),
        ...(restored ? [t('commerce.cart.approval.previousRejectedRestored')] : []),
      ].join(' '),
    previousOrganization: ({ carriedLineCount, quoteLeftBehind, creationNotAllowed }) => {
      if (creationNotAllowed) return t('commerce.cart.previousOrganization.creationNotAllowed');
      if (quoteLeftBehind) return t('commerce.cart.previousOrganization.quote');
      return t(
        carriedLineCount > 0
          ? 'commerce.cart.previousOrganization.carried'
          : 'commerce.cart.previousOrganization.nothingCarried',
      );
    },
    readOnlyNote: t('commerce.cart.readOnlyNote'),
    upsells: {
      heading: t('commerce.cart.upsells.heading'),
      noPriceLabel: t('commerce.common.priceOnRequest'),
      fromVariantsLabel: t('product.priceFromVariants'),
    },
    banner: {
      qrCreated: t('commerce.cart.banner.qrCreated'),
      listAdded: (listName: string) => format(t('commerce.cart.banner.listAdded'), { list: listName }),
    },
    cta: {
      checkout: t('commerce.cart.cta.checkout'),
      submitForApproval: t('commerce.common.submitForApproval'),
      awaitingApproval: t('commerce.cart.cta.awaitingApproval'),
      blockedByOrganization: t('commerce.cart.cta.blockedByOrganization'),
    },
  };
}
