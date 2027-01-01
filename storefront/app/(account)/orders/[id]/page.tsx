import type { ReactNode } from 'react';
import {
  addOrderComment,
  cancelMyOrder,
  cloneOrderToQuote,
  getMyOrder,
  listOrderComments,
  reorderOrder,
  resolveOrderStatusLabel,
  type OrderComment,
} from '../../../../lib/api/orders';
import { retryOrderPayment } from '../../../../lib/api/payments';
import { offersCancellation } from '../../../../lib/order-cancel';
import { isClosedOrder, offersPaymentRetry, paymentRetryDestination } from '../../../../lib/payment-retry';
import { getReturnable, getWithdrawalAvailability } from '../../../../lib/api/returns';
import { isPastStatutoryPeriod, withdrawalDate, withdrawalHref } from '../../../../lib/returns/withdrawal';
import type { WithdrawalAvailability } from '@endora-commerce/contracts';
import { mayStartReturn, orderReturnAction, type OrderReturnAction } from '../../../../lib/returns/returnForm';
import { getMe } from '../../../../lib/api/account';
import { memberSession } from '../../../../lib/commerce-permissions';
import { orderBuyerActions } from '../../../../lib/orders/order-actions';
import { downloadLabelKey, getOrderTransferDetails, listMyOrderInvoices, invoiceDownloadUrl } from '../../../../lib/api/invoices';
import { getSessionCookie } from '../../../../lib/session';
import { getServerContext } from '../../../../lib/server-context';
import { StorefrontApiError } from '../../../../lib/api/client';
import { isRecordId } from '../../../../lib/record-id';
import { tForLocale } from '../../../../lib/i18n/messages';
import { paymentJustReceived, resolvePaymentReturnNotice } from '../../../../lib/orders/payment-return-notice';
import { readAmountSide } from '../../../../lib/orders/amount-side';
import { isJustPlaced, justPlacedOrderHref } from '../../../../lib/orders/just-placed';
import { OrderDeliveryAndPayment } from '../../../../components/orders/OrderDeliveryAndPayment';
import { OrderItemsTable } from '../../../../components/orders/OrderItemsTable';
import { SentWithdrawals } from '../../../../components/returns/SentWithdrawals';
import { TransferDetails } from '../../../../components/checkout/TransferDetails';
import { OrderPayerLine } from '../../../../components/account/PaidOrders';
import { PurchaseTracker } from '../../../../components/analytics/EcommerceTrackers';
import { AmountDueNotice, amountStillDue } from '../../../../components/account/AmountDueNotice';
import { purchaseTrackingPayload } from '../../../../lib/analytics/purchase-eligibility';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { ORDER_ERRORS, paymentRetryRefusedHref } from '../../../../lib/orders/order-errors';
import { encodeLeftOut, readLeftOut } from '../../../../lib/orders/left-out';
import { OrderLeftOutNotice } from '../../../../components/orders/OrderLeftOutNotice';
import { LocalizedLink } from '../../../../lib/i18n/localized-link';
import { format } from '../../../../lib/i18n/format';
import { formatMoney } from '../../../../lib/i18n/money';
import { codeLabel, richText } from '../../../../lib/account/labels';
import { TableScroll } from '../../../../components/TableScroll';
import { formatDayAndTime } from '../../../../lib/i18n/moment';
import { recordTitle } from '../../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const title = await recordTitle(async () => {
    const session = await getSessionCookie();
    if (!session || !isRecordId(id)) return null;
    return ['account.paidOrders.heading.detail', { number: (await getMyOrder(session, id)).businessId }];
  }, 'account.orders.heading');
  return { title, robots: { index: false, follow: false } };
}

/**
 * A buyer's order (T158): the one just placed, which the page thanks for, or any
 * prior one, headed by its number (issue #3286). The page also surfaces the `nextAction`
 * the backend returned — for the bank-transfer driver this is
 * `awaiting_transfer` and the page tells the buyer what to do next.
 */

export default async function OrderConfirmationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  /**
   * `error` is written by every server action on this page. It had been
   * written and never read — the page took no `searchParams` at all — so a
   * reorder or a comment that failed redirected the buyer back to a page that
   * said nothing. Issue #264 needed the same channel for a refused payment.
   *
   * Issue #274 then made this page where every payment gateway returns the
   * buyer, so it also reads why they are back (`payment`). Issue #3286 —
   * `placed` says the order was placed a moment ago (`lib/orders/just-placed.ts`).
   *
   * Kept optional: Next.js always passes it to a page, but the fallback costs
   * nothing and the destructure cannot throw on a caller that does not.
   */
  searchParams?: Promise<{
    payment?: string;
    error?: string;
    placed?: string;
    /** Issue #3558 — what ordering again left out (`lib/orders/left-out.ts`), and where the rest went. */
    leftOut?: string;
    cartId?: string;
    rfqId?: string;
  }>;
}): Promise<ReactNode> {
  const session = await getSessionCookie();
  const { id } = await params;
  const { payment: paymentReturn, error: actionError, placed, leftOut, cartId, rfqId } = (await searchParams) ?? {};
  if (!session) {
    // The marker comes back from the sign-in, so its query is encoded.
    return await localeRedirect(`/login?next=${placed === '1' ? encodeURIComponent(justPlacedOrderHref(id)) : `/orders/${id}`}`);
  }

  const { locale, ctx, modules, timeZone } = await getServerContext();
  const t = tForLocale(locale);
  const actionErrorKey = ORDER_ERRORS.errorKey(actionError?.trim());

  const notFound = (
    <div className="b2b-auth">
      <h1>{t('account.order.notFound.heading')}</h1>
      <p className="b2b-auth__error">{t('account.order.notFound.body')}</p>
    </div>
  );
  // Issue #749 — an id that cannot name an order is not asked for: the API answers it 500.
  if (!isRecordId(id)) return notFound;

  let order;
  try {
    order = await getMyOrder(session, id);
  } catch (err) {
    if (err instanceof StorefrontApiError && err.status === 404) return notFound;
    throw err;
  }

  let comments: OrderComment[] = [];
  try {
    comments = await listOrderComments(session, id);
  } catch {
    comments = [];
  }

  const paymentNotice = isClosedOrder(order.status) ? null : resolvePaymentReturnNotice(paymentReturn, order.paymentStatus);
  /**
   * The GA4 `purchase` conversion for this order (issue #277).
   *
   * Issue #274 made this page where every gateway returns the buyer, and it
   * rendered no tracker — so from that change until this one, a PayU or
   * Autopay buyer completed a payment and was counted nowhere. The eligibility
   * rule is the one `/checkout/success` applies, reused rather than restated:
   * a gateway order counts once its payment is confirmed, an order settled out
   * of band counts at placement, and a refunded or failed one never counts.
   *
   * Not gated on `?payment=`, deliberately. That marker says a gateway sent
   * the buyer here, and a buyer who closed the tab mid-redirect and opened the
   * order from their list an hour later arrives without it — the conversion is
   * no less real. What stops this from counting the same order on every visit
   * is the platform's claim, which the tracker spends before it fires and
   * which was never opened for any order placed before this existed.
   */
  const purchase = purchaseTrackingPayload(order);
  // Terminal orders close commenting; a pending payment surfaces a Pay CTA.
  const isTerminal = isClosedOrder(order.status);
  // Deliberately narrow, and it stays narrow after feature 085 widened the two
  // predicates below it: this is the "we are waiting for your money" hint, and
  // an order whose payment was declined gets the stronger retry hint instead —
  // `failed` is only ever written by the gateway settlement ingress, so such an
  // order is always a gateway order and `canRetryPayment` is always true for
  // it. Widening this would print both.
  const awaitingPayment = !isTerminal && order.paymentStatus === 'awaiting_payment';
  // Issue #3291 — read from the order's payment method: `nextAction` is only on the reply to the
  // placement, so a page that reads the order never saw it.
  const byTransfer = order.paymentMethod.kind === 'bank_transfer';
  // Issue #3757 — returns of an unpaid order pay nothing out: they lower what is left to pay.
  const amountDue = amountStillDue(order);
  const nothingLeft = amountDue !== undefined && amountDue.due <= 0;
  const transfer = byTransfer && awaitingPayment && !nothingLeft ? await getOrderTransferDetails(session, order.id) : null;
  // Issue #264 — a declined payment leaves the order open, so it can be paid again; an order that is
  // over cannot. See `lib/payment-retry.ts`.
  const canRetryPayment = offersPaymentRetry(order);
  // Feature 085 (US3) — read, never derived. The rule needs the configured
  // status graph and the payment method's configured failure status, so the
  // platform decides it and sends the answer; see `lib/order-cancel.ts`.
  const canCancel = offersCancellation(order);

  // Feature 170 (`specs/170-organization-roles/`, FR-057) — the member's role decides which of
  // the order's actions are offered: *Order again → cart* with `carts.create`, *Order again →
  // quote request* with `quote_requests.create` (WP-16), a return with `returns.create` (WP-14b).
  // Read once for all three; a session that cannot be read keeps today's page, the API being the
  // gate.
  const member = memberSession(await getMe(session).catch(() => null));
  const roleActions = orderBuyerActions(member);
  // Issue #672 (Principle XVII item 5) — the clone into a quote request is `quote_requests`'s, and
  // is offered only while it is present; both gates must allow.
  const actions = {
    ...roleActions,
    cloneToQuote: roleActions.cloneToQuote && modules.isPresent('quote_requests'),
  };

  // Surface a return/complaint entry point directly on the order — a return when
  // any line is returnable, a complaint when none is (feature 155, FR-018/FR-021:
  // `eligible: false` with `no_returnable_lines` still takes a complaint), nothing
  // otherwise. Falls back to hidden on any error so the page never breaks.
  //
  // Feature 170 (FR-052, FR-057): only for a member whose role holds `returns.create`. A session
  // that cannot be read keeps today's entry — `POST /api/v1/returns` is the gate.
  //
  // Issue #672 — and only while `returns` is present: off, it is not even asked.
  let returnAction: OrderReturnAction | null = null;
  // Issue #905 — the consumer's right to withdraw, whatever their role: the backend answers it to
  // the account that placed the order and to nobody else.
  let withdrawal: WithdrawalAvailability | null = null;
  // What they already withdrew from, also once nothing more can be.
  let sentWithdrawals: WithdrawalAvailability | null = null;
  if (modules.isPresent('returns')) {
    const [returnable, availability] = await Promise.all([
      getReturnable(session, id).catch(() => null),
      getWithdrawalAvailability(session, id, ctx).catch(() => null),
    ]);
    returnAction = returnable ? orderReturnAction(returnable, order.id, locale, mayStartReturn(member)) : null;
    withdrawal = availability?.available ? availability : null;
    sentWithdrawals = availability;
  }

  // Issue #904 — the totals on the side the shop shows this buyer prices on,
  // read as the cart reads it: from the first line.
  const side = await readAmountSide(order.items, ctx);

  // Invoices attached to this order (feature 047). Hidden when none are ready.
  let invoices: Awaited<ReturnType<typeof listMyOrderInvoices>> = [];
  try {
    invoices = await listMyOrderInvoices(session, id);
  } catch {
    invoices = [];
  }

  return (
    <div className="b2b-auth max-w-[720px]">
      {/* Feature 049 — GA4 purchase (no-op unless Enhanced Ecommerce is on). */}
      {purchase ? <PurchaseTracker order={purchase} orderId={order.id} /> : null}
      {isJustPlaced({ placed, payment: paymentReturn }, order) ? (
        <>
          <h1>{t('account.order.heading')}</h1>
          <p className="b2b-auth__success">
            {richText(t('account.order.received'), { number: <strong>{order.businessId}</strong> })}
          </p>
        </>
      ) : (
        <h1>{format(t('account.paidOrders.heading.detail'), { number: order.businessId })}</h1>
      )}

      {/* Issue #745 — `?error=` is a code; one this page does not know reads as its generic failure. */}
      {actionErrorKey ? (
        <p role="alert" className="b2b-auth__error">
          {t(actionErrorKey)}
        </p>
      ) : null}

      <OrderLeftOutNotice
        report={readLeftOut(leftOut, order.items)}
        next={
          cartId && isRecordId(cartId)
            ? { href: `/checkout?cartId=${cartId}`, label: t('account.order.leftOut.toCheckout') }
            : rfqId && isRecordId(rfqId)
              ? { href: `/quote-requests/${rfqId}`, label: t('account.order.leftOut.toQuote') }
              : null
        }
        locale={locale}
      />

      {paymentNotice ? <p className="b2b-auth__hint">{t(paymentNotice)}</p> : null}
      {!isTerminal && paymentJustReceived(paymentReturn, order.paymentStatus) ? (
        <p className="b2b-auth__success" role="status">
          {t('orders.paymentReturn.paid')}
        </p>
      ) : null}

      {/* `specs/182-related-payers/` FR-073 — who is billed, when it is not the buyer. */}
      <OrderPayerLine payer={order.payer} locale={locale} />

      <AmountDueNotice order={order} locale={locale} online={order.paymentMethod.kind === 'gateway' && !canRetryPayment} />

      {transfer ? <TransferDetails details={transfer} total={amountDue?.due ?? order.total} lowered={amountDue !== undefined} currency={order.currency} locale={locale} /> : null}

      {canRetryPayment ? (
        <div className="mb-6">
          <p className="b2b-auth__hint">
            {order.paymentStatus === 'failed' && !amountDue ? `${t('order.payment.retry.hint')} ` : null}
            {t(amountDue ? 'order.payment.retry.alreadyPaid' : 'order.payment.retry.continues')}
          </p>
          <form action={retryPaymentAction} className="mt-2 inline">
            <input type="hidden" name="id" value={order.id} />
            {amountDue ? <input type="hidden" name="shownAmount" value={amountDue.due} /> : null}
            <button type="submit" className="btn btn--primary btn--sm">
              {amountDue
                ? format(t('order.payment.retry.payAmount'), { amount: formatMoney(amountDue.due, order.currency, locale) })
                : t(order.paymentStatus === 'failed' ? 'order.payment.retry.cta' : 'order.payment.retry.pay')}
            </button>
          </form>
        </div>
      ) : null}

      {canCancel ? (
        <div className="mb-6">
          <p className="b2b-auth__hint">{t('order.cancel.hint')}</p>
          <form action={cancelOrderAction} className="mt-2 inline">
            <input type="hidden" name="id" value={order.id} />
            <button type="submit" className="btn btn--outline btn--sm">
              {t('order.cancel.cta')}
            </button>
          </form>
        </div>
      ) : null}

      <SentWithdrawals availability={sentWithdrawals} locale={locale} />

      {withdrawal ? (
        <div className="mb-6">
          <p className="b2b-auth__hint">
            {withdrawal.periodEndsAt && !isPastStatutoryPeriod(withdrawal)
              ? format(t('account.withdraw.orderHintUntil'), {
                  date: withdrawalDate(withdrawal.periodEndsAt, locale, withdrawal.timeZone),
                })
              : t('account.withdraw.orderHint')}
          </p>
          <LocalizedLink href={withdrawalHref(order.id)} className="btn btn--outline mt-2">
            {t('account.withdraw.here')}
          </LocalizedLink>
        </div>
      ) : null}

      <div className="mb-6 flex flex-wrap gap-2">
        {actions.reorder ? (
          <form action={reorderAction} className="inline">
            <input type="hidden" name="id" value={order.id} />
            <button type="submit" className="btn btn--outline btn--sm">
              {t('account.order.reorderToCart')}
            </button>
          </form>
        ) : null}
        {actions.cloneToQuote ? (
          <form action={reorderToQuoteAction} className="inline">
            <input type="hidden" name="id" value={order.id} />
            <button type="submit" className="btn btn--outline btn--sm">
              {t('account.order.reorderToQuote')}
            </button>
          </form>
        ) : null}
        {returnAction ? (
          <LocalizedLink href={returnAction.href} className="btn btn--outline btn--sm">
            {returnAction.label}
          </LocalizedLink>
        ) : null}
        {(invoices ?? []).map((inv) => (
          <a
            key={inv.id}
            href={invoiceDownloadUrl(order.id, inv.id)}
            target="_blank"
            rel="noreferrer"
            className="btn btn--outline btn--sm"
          >
            {format(t(downloadLabelKey(inv.kind)), { number: inv.number })}
          </a>
        ))}
        <LocalizedLink href="/orders" className="btn btn--ghost btn--sm">
          {t('account.order.allOrders')}
        </LocalizedLink>
      </div>

      <h2 className="mt-10">{t('account.common.status')}</h2>
      <TableScroll label={t('account.common.status')}>
        <table className="b2b-account__table">
          <tbody>
            <tr>
              <th scope="row">{t('account.order.status.order')}</th>
              <td>{resolveOrderStatusLabel(order, locale)}</td>
            </tr>
            <tr>
              <th scope="row">{t('account.order.status.payment')}</th>
              <td>{codeLabel(t, 'account.paymentStatus', order.paymentStatus)}</td>
            </tr>
            <tr>
              <th scope="row">{t('account.order.status.placed')}</th>
              <td>{formatDayAndTime(order.placedAt, locale, timeZone)}</td>
            </tr>
          </tbody>
        </table>
      </TableScroll>

      <OrderDeliveryAndPayment order={order} locale={locale} />

      <h2 className="mt-10">{t('account.common.items')}</h2>
      <OrderItemsTable order={order} locale={locale} side={side} />

      {awaitingPayment && !nothingLeft ? (
        <p className="b2b-auth__hint">
          {t('account.order.awaitingPayment')}{' '}
          {byTransfer
            ? transfer?.kind === 'account'
              ? t('account.order.awaitingTransfer')
              : null
            : amountDue
              ? null
              : t('account.order.completePayment')}
        </p>
      ) : null}

      <h2 className="mt-10">{t('account.order.comments.heading')}</h2>
      {comments.length === 0 ? (
        <p className="b2b-auth__hint">{t('account.order.comments.none')}</p>
      ) : (
        <ul className="b2b-account__comments">
          {comments.map((c) => (
            <li key={c.id}>
              <small>{formatDayAndTime(c.createdAt, locale, timeZone)}</small>
              <p>{c.body}</p>
            </li>
          ))}
        </ul>
      )}
      {isTerminal ? (
        <p className="b2b-auth__hint">{t('account.order.comments.closed')}</p>
      ) : (
        <form action={addCommentAction} className="mt-4">
          <input type="hidden" name="id" value={order.id} />
          <textarea
            name="body"
            required
            aria-label={t('account.order.comments.label')}
            rows={4}
            placeholder={t('account.order.comments.placeholder')}
            className="w-full resize-y rounded-md border border-line bg-surface px-[12px] py-[10px] text-[14px] leading-[1.5] text-fg placeholder:text-muted focus:border-line-strong focus:outline-none"
          />
          <div className="mt-4">
            <button type="submit" className="btn btn--outline btn--sm">
              {t('account.order.comments.submit')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

async function addCommentAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const id = (formData.get('id') as string) ?? '';
  const body = ((formData.get('body') as string) ?? '').trim();
  if (body) {
    try {
      await addOrderComment(session, id, body);
    } catch (err) {
      return await localeRedirect(`/orders/${id}?error=${ORDER_ERRORS.failureCode(err, 'COMMENT_FAILED')}`);
    }
  }
  return await localeRedirect(`/orders/${id}`);
}

async function reorderAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const id = (formData.get('id') as string) ?? '';
  let target = '/cart';
  try {
    const result = await reorderOrder(session, id);
    target = result.checkoutUrl || '/cart';
    if (result.unavailableItems.length > 0) {
      const query = new URLSearchParams({ leftOut: encodeLeftOut(result.unavailableItems) });
      // Nothing of the order in the basket: there is no checkout to go on to.
      if (result.addedCount !== 0) query.set('cartId', result.cartId);
      target = `/orders/${id}?${query.toString()}`;
    }
  } catch (err) {
    return await localeRedirect(`/orders/${id}?error=${ORDER_ERRORS.failureCode(err, 'REORDER_FAILED')}`);
  }
  return await localeRedirect(target);
}

/**
 * Pay this order again (issue #264).
 *
 * The redirect target is computed inside the `try` and taken outside it:
 * `redirect()` works by throwing, so calling it in the `try` would be caught by
 * the very handler meant for API failures.
 */
async function retryPaymentAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const id = (formData.get('id') as string) ?? '';

  let target: string;
  try {
    // What the button said: the platform never starts a payment of more than that.
    const shown = formData.get('shownAmount');
    const result = await retryOrderPayment(session, id, typeof shown === 'string' ? Number(shown) : undefined);
    target = paymentRetryDestination(result) ?? paymentRetryRefusedHref(id, result.opened);
  } catch (err) {
    target = `/orders/${id}?error=${ORDER_ERRORS.failureCode(err, 'PAYMENT_RETRY_FAILED')}`;
  }
  return await localeRedirect(target);
}

/**
 * Cancel this order (feature 085, US3).
 *
 * The buyer **cancels** — the owner's ruling is that there is no approval step
 * and no pending state — so this is one call and a reload of the same page,
 * which then shows the order cancelled and no longer offers the control. A
 * refusal comes back through the page's own `?error=` channel, as a code the
 * page words (issue #745).
 */
async function cancelOrderAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const id = (formData.get('id') as string) ?? '';
  try {
    await cancelMyOrder(session, id);
  } catch (err) {
    return await localeRedirect(`/orders/${id}?error=${ORDER_ERRORS.failureCode(err, 'CANCEL_FAILED')}`);
  }
  return await localeRedirect(`/orders/${id}`);
}

async function reorderToQuoteAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const id = (formData.get('id') as string) ?? '';
  let target = '/quote-requests';
  try {
    const { ctx } = await getServerContext();
    const { quoteRequestId, unavailableItems } = await cloneOrderToQuote(session, id, ctx);
    if (unavailableItems && unavailableItems.length > 0) {
      const query = new URLSearchParams({ leftOut: encodeLeftOut(unavailableItems), rfqId: quoteRequestId });
      target = `/orders/${id}?${query.toString()}`;
    }
  } catch (err) {
    return await localeRedirect(`/orders/${id}?error=${ORDER_ERRORS.failureCode(err, 'REORDER_TO_QUOTE_FAILED')}`);
  }
  return await localeRedirect(target);
}
