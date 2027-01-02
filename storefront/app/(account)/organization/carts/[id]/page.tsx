import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { getOrganizationCart, type OrgCartDetail } from '../../../../../lib/api/cart';
import { getAnonCartCookie, getSessionCookie } from '../../../../../lib/session';
import { getMe } from '../../../../../lib/api/account';
import { localeRedirect } from '../../../../../lib/i18n/navigation';
import { LocalizedLink } from '../../../../../lib/i18n/localized-link';
import { getServerContext } from '../../../../../lib/server-context';
import { tForLocale } from '../../../../../lib/i18n/messages';
import { format } from '../../../../../lib/i18n/format';
import { codeLabel } from '../../../../../lib/account/labels';
import {
  REJECT_REASON_MAX_LENGTH,
  orgCartDoneKey,
  orgCartErrorKey,
} from '../../../../../lib/account/org-cart-approval';
import { CartSubmitButton } from '../../../../../components/CartSubmitButton';
import { organizationAreaAccess } from '../../../../../lib/account/organization-area';
import { NetMoney, OrgCartOwner } from '../../../../../components/account/OrgCartParts';
import { orgCartOrderHref } from '../../../../../lib/account/org-cart-order';
import { isRecordId } from '../../../../../lib/record-id';
import { approveCartAction, rejectCartAction } from './actions';
import { CartTotals } from '../../../../../components/CartTotals';
import { cartDiscounts } from '../../../../../lib/cart-discounts';
import { cartTotalsStrings } from '../../../../../lib/cart-totals-strings';
import { TableScroll } from '../../../../../components/TableScroll';
import { formatMoney } from '../../../../../lib/i18n/money';
import { formatDayAndTime } from '../../../../../lib/i18n/moment';
import { pageTitle } from '../../../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.orgCarts.heading'), robots: { index: false, follow: false } };
}

/** Why the cart was approved and is not any more; the coupon's sentence names its code. */
const APPROVAL_RETURN_KEYS = {
  prices_updated: 'account.orgCart.pricesUpdated',
  cart_changed: 'account.orgCart.changed',
} as const;

/**
 * One cart of the Organization, for a member who may approve carts (issue #650;
 * feature 170, FR-032, FR-033): who owns it, what is in it, what it totals and
 * when it was sent — and, while it is awaiting approval, the two answers.
 * Approve is the one primary action; reject sits behind a disclosure, away from
 * it, because it needs a reason and cannot be taken back. The approver's own
 * cart offers no answer: the API refuses it (`CART_APPROVAL_SELF_APPROVE`), so
 * the page says who answers it instead.
 *
 * The permission and the Organization are the API's to enforce (404 for a cart
 * of another Organization, 403 without `carts.approve`); the page asks the same
 * of the session, to say so rather than render an empty screen, and sends a
 * personal Organization's member to the account page (FR-070a).
 */
export default async function OrganizationCartPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string; error?: string }>;
}): Promise<ReactNode> {
  const { id } = await params;
  const query = await searchParams;
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const me = await getMe(session);
  const access = organizationAreaAccess(me, 'carts');
  if (access === 'absent') return await localeRedirect('/account');
  const { locale, ctx, timeZone } = await getServerContext();
  const t = tForLocale(locale);
  const back = (
    <p className="mb-3 mt-0 text-[13px]">
      <LocalizedLink href="/organization/carts" className="b2b-account__link b2b-account__link--standalone">← {t('account.orgCart.back')}</LocalizedLink>
    </p>
  );
  if (access === 'refused') {
    return (
      <>
        <h1>{t('account.orgCarts.heading')}</h1>
        <p className="b2b-auth__error">{t('account.orgCarts.approverOnly')}</p>
      </>
    );
  }

  const anon = await getAnonCartCookie();
  let cart: OrgCartDetail | null = null;
  try {
    // Issue #749 — an id that cannot name a cart is not asked for: the API answers it 500,
    // which this page would word as a failed load rather than as no such cart.
    if (isRecordId(id)) cart = await getOrganizationCart({ session, ...(anon ? { anon } : {}) }, id, ctx);
  } catch {
    return (
      <>
        {back}
        <h1>{t('account.orgCarts.heading')}</h1>
        <p className="b2b-auth__error" role="alert">
          {t('account.orgCart.loadFailed')}
        </p>
      </>
    );
  }
  if (!cart) {
    return (
      <>
        {back}
        <h1>{t('account.orgCarts.heading')}</h1>
        <p className="b2b-auth__error" role="alert">
          {t('account.orgCart.notFound')}
        </p>
      </>
    );
  }

  const doneKey = orgCartDoneKey(query.done);
  const errorKey = orgCartErrorKey(query.error);
  const reasonInvalid = query.error === 'REASON_REQUIRED' || query.error === 'REASON_TOO_LONG';
  const when = (iso: string | null): string => (iso ? formatDayAndTime(iso, locale, timeZone) : '—');
  const pending = cart.approvalStatus === 'pending';
  const ownCart = cart.ownerCustomerAccountId === me.customerAccount.id;
  const net = t('commerce.common.net');
  const orderHref = orgCartOrderHref(cart, me.customerAccount);
  // Issue #3634 — what the approver decides on, under the lines. An empty cart comes to nothing,
  // and an older backend answers no amounts: then the lines' total stays where it was.
  const amounts =
    cart.items.length > 0 && cart.grandTotal && cart.vat ? { grandTotal: cart.grandTotal, vat: cart.vat } : null;
  // Issue #4015 — the coupon and the promotions without a code apart, as in the basket its buyer sees.
  const discounts = cartDiscounts(cart);
  const off = ({ amount, currency }: { amount: number; currency: string }): string => `−${formatMoney(amount, currency, locale)}`;

  return (
    <>
      {back}
      <h1>{format(t('account.orgCart.heading'), { owner: cart.ownerDisplayName })}</h1>

      {doneKey ? (
        <p className="b2b-auth__success" role="status">
          {t(doneKey)}
        </p>
      ) : null}
      {errorKey && !reasonInvalid ? (
        <p className="b2b-auth__error" role="alert">
          {t(errorKey)}
        </p>
      ) : null}

      {/* Issue #3386 — `minmax(0,1fr)`: the value column may be narrower than a long e-mail address,
          which then breaks inside it instead of running out of the card on a phone. */}
      <dl className="my-4 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-2 text-[13px]">
        <dt className="text-muted">{t('account.orgCarts.col.owner')}</dt>
        <dd className="m-0">
          <OrgCartOwner name={cart.ownerDisplayName} email={cart.ownerEmail} />
        </dd>
        <dt className="text-muted">{t('account.common.status')}</dt>
        <dd className="m-0">
          <span className={`b2b-cart-status b2b-cart-status--${cart.status}`}>
            {codeLabel(t, 'account.cartStatus', cart.status)}
          </span>
        </dd>
        <dt className="text-muted">{t('account.orgCarts.col.approval')}</dt>
        <dd className="m-0">
          <span className={`b2b-cart-approval b2b-cart-approval--${cart.approvalStatus}`}>
            {codeLabel(t, 'account.cartApprovalStatus', cart.approvalStatus)}
          </span>
        </dd>
        <dt className="text-muted">{t('account.orgCart.submittedAt')}</dt>
        <dd className="m-0">{when(cart.submittedForApprovalAt)}</dd>
        {cart.approvedAt ? (
          <>
            <dt className="text-muted">{t('account.orgCart.approvedAt')}</dt>
            <dd className="m-0">{when(cart.approvedAt)}</dd>
          </>
        ) : null}
        {cart.rejectedAt ? (
          <>
            <dt className="text-muted">{t('account.orgCart.rejectedAt')}</dt>
            <dd className="m-0">{when(cart.rejectedAt)}</dd>
            <dt className="text-muted">{t('account.orgCart.rejectedReason')}</dt>
            <dd className="m-0 whitespace-pre-line">{cart.rejectedReason ?? '—'}</dd>
          </>
        ) : null}
        {orderHref ? (
          <>
            <dt className="text-muted">{t('account.orders.col.order')}</dt>
            <dd className="m-0">
              <LocalizedLink href={orderHref} className="b2b-account__link b2b-account__link--standalone">{t('account.orgCart.viewOrder')}</LocalizedLink>
            </dd>
          </>
        ) : null}
        {amounts ? null : (
          <>
            <dt className="text-muted">{t('account.common.total')}</dt>
            {/* Issue #751 — an order empties the cart it was placed from: its total is not zero, it is not here. */}
            <dd className="m-0 font-semibold">
              {cart.status === 'completed' ? '—' : <NetMoney locale={locale} money={cart.total} netLabel={net} />}
            </dd>
          </>
        )}
      </dl>

      <h2>{t('account.orgCart.lines')}</h2>
      {cart.items.length === 0 ? (
        <p>{t('account.orgCart.noLines')}</p>
      ) : (
        <TableScroll label={t('account.orgCart.lines')}>
          <table className="b2b-account__table">
            <thead>
              <tr>
                <th>{t('account.common.product')}</th>
                <th>{t('account.common.quantity')}</th>
                <th>{t('account.order.items.unitPrice')}</th>
                <th>{t('account.order.items.lineTotal')}</th>
              </tr>
            </thead>
            <tbody>
              {cart.items.map((line) => (
                <tr key={line.id}>
                  <td>
                    {line.displayName ?? t('account.orgCart.unknownProduct')}
                    {line.variantLabel ? <small className="block [overflow-wrap:anywhere]">{line.variantLabel}</small> : null}
                    {(line.variantSku ?? line.productSku) ? (
                      <small className="block text-subtle">
                        {format(t('account.common.sku'), { sku: line.variantSku ?? line.productSku ?? '' })}
                      </small>
                    ) : null}
                  </td>
                  <td>{line.quantity}</td>
                  <td>
                    <NetMoney locale={locale} money={line.unitPrice} netLabel={net} />
                  </td>
                  <td>
                    <NetMoney locale={locale} money={line.lineTotal} netLabel={net} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
      {amounts ? (
        <div className="mt-4 mb-6 sm:ml-auto sm:max-w-[420px]">
          <CartTotals
            subtotal={cart.total}
            discount={discounts.total}
            grandTotal={amounts.grandTotal}
            vat={amounts.vat}
            itemCount={cart.items.length}
            locale={locale}
            displayMode="both"
            grossTotalFirst
            strings={{ ...cartTotalsStrings(t), grandTotalLabel: t('account.orgCart.toPay') }}
          />
          {discounts.promotion && discounts.coupon ? (
            <p className="mb-0 mt-2 text-[12px] text-fg">
              <code className="font-mono font-semibold text-ok">{discounts.coupon.code}</code> · {t('commerce.cart.coupon.active')} —{' '}
              {off(discounts.coupon)}
            </p>
          ) : null}
          {discounts.promotion ? (
            <p className="mb-0 mt-2 text-[12px] text-fg">{format(t('checkout.coupon.promotion'), { amount: off(discounts.promotion) })}</p>
          ) : null}
          <p className="mb-0 mt-2 text-[12px] text-muted">{t('account.orgCart.toPayNote')}</p>
        </div>
      ) : null}

      <h2>{t('account.orgCart.decision')}</h2>
      {cart.approvalReturn ? (
        <p className="text-[13px]" role="status">
          {cart.approvalReturn.cause === 'coupon_dropped'
            ? format(t('account.orgCart.couponDropped'), { code: cart.approvalReturn.code })
            : t(APPROVAL_RETURN_KEYS[cart.approvalReturn.cause])}
        </p>
      ) : null}
      {pending && ownCart ? (
        <p className="text-[13px] text-muted">{t('account.orgCart.ownCart')}</p>
      ) : pending ? (
        <div className="grid gap-6">
          <form action={approveCartAction} className="flex flex-wrap items-center gap-3">
            <input type="hidden" name="cartId" value={cart.id} />
            <CartSubmitButton
              className="btn btn--dark min-h-touch"
              label={t('account.orgCart.approve')}
              pendingLabel={t('account.orgCart.approving')}
            />
            <span className="text-[13px] text-muted">{t('account.orgCart.approveHint')}</span>
          </form>

          <details open={reasonInvalid} className="rounded-md border border-line p-[14px]">
            <summary className="min-h-touch cursor-pointer content-center text-[13px] font-medium">
              {t('account.orgCart.rejectToggle')}
            </summary>
            <form action={rejectCartAction} className="b2b-auth__form mt-3">
              <input type="hidden" name="cartId" value={cart.id} />
              <div className="b2b-auth__field">
                <label htmlFor="reject-reason">{t('account.orgCart.reasonLabel')}</label>
                <textarea
                  id="reject-reason"
                  name="reason"
                  rows={3}
                  required
                  maxLength={REJECT_REASON_MAX_LENGTH}
                  placeholder=" "
                  aria-describedby={reasonInvalid ? 'reject-reason-error' : 'reject-reason-hint'}
                  aria-invalid={reasonInvalid || undefined}
                />
              </div>
              {reasonInvalid && errorKey ? (
                <p id="reject-reason-error" className="b2b-auth__error m-0" role="alert">
                  {t(errorKey)}
                </p>
              ) : (
                <p id="reject-reason-hint" className="m-0 text-[12px] text-muted">
                  {t('account.orgCart.reasonHint')}
                </p>
              )}
              <div>
                <CartSubmitButton
                  className="btn btn--outline min-h-touch"
                  label={t('account.orgCart.reject')}
                  pendingLabel={t('account.orgCart.rejecting')}
                />
              </div>
            </form>
          </details>
        </div>
      ) : (
        <p className="text-[13px] text-muted">{t('account.orgCart.notPending')}</p>
      )}
    </>
  );
}
