import { amountGivenBack, amountLowered, compareDecimals, moneyDifference, moneySum, refundedThroughPayments, refundsOutsidePayments, totalLessLowered, type OrderReturnRefund } from '@endora-commerce/contracts';

/** What an invoice is told about the order's money when it is issued. */
export interface InvoicePaidInput {
  /** The order's stored total (a two-place decimal). */
  readonly orderTotal: string | number;
  /** The order's payment status. */
  readonly paymentStatus: string;
  /** The kind of the order's payment method, as placement stamped it; `null` when unknown. */
  readonly paymentKind: string | null;
  /** What `payments` captured and refunded over the captured attempts; `null` when nothing was captured or `payments` is absent. `reportedOfPaidByHand`: `PaymentRecord`'s, summed. `returnedOutside`: what an operator gave back of a payment above the lowered amount (issue #3765). */
  readonly payments: { readonly captured: string; readonly refunded: string; readonly reportedOfPaidByHand?: string; readonly returnedOutside?: string } | null;
  /** The money-moving resolutions of the order's settled return cases; empty when `returns` is absent. */
  readonly returnRefunds: readonly OrderReturnRefund[];
  /**
   * Issues #2754, #2787 — a VAT invoice: the refunds of cases whose
   * correction is issued straight after it (`awaitingCorrection`) are not
   * netted out, since the correction documents them; nor does an operator's
   * refunded mark count them. A proforma, which shows the reduction, nets
   * them as any other.
   */
  readonly excludeAwaitingCorrection?: boolean;
}

export interface InvoicePaidPosition {
  /** What the buyer paid and kept paid: received less refunded, never below 0. */
  readonly paid: string;
  /** Everything refunded for the order, each refund once. */
  readonly refunded: string;
  /** Something was refunded, and the refunds return everything received and cover the whole order (owner ruling of 2026-10-24). */
  readonly refundedInFull: boolean;
}

/**
 * What an invoice records as paid, and whether the order was refunded in full
 * before it was invoiced — issue #417, extended by issue #428 to the refunds
 * that never pass through `payments`
 * (`specs/pricing/worked-examples.md` §10.17).
 *
 * **Received.** What `payments` captured, over the captured attempts; with
 * nothing captured, the order's stored total when the order is recorded as paid
 * (a transfer an operator confirmed) or as refunded (it was paid, then refunded),
 * less what returns lowered the amount to pay or its debt on a credit limit by
 * (issues #3757, #3764);
 * otherwise nothing — an order on credit terms is unpaid by arrangement.
 *
 * **Refunded, each refund once.**
 * - What `payments` recorded as refunded from the captured attempts — a gateway
 *   refund, reflected by the gateway's webhook.
 * - The issued refunds of the order's settled returns that `payments` never
 *   sees: every credit-limit top-up, and every refund that a person sends, once an
 *   operator confirmed that it went out (issue #3819); until then it has not
 *   happened. A gateway order's other money refund is the gateway's, and
 *   `payments` already counts it. When the provider reports a refund paid by
 *   hand as well, it is counted once.
 * - What an operator recorded as given back of a payment that took more than the order's returns had left to pay
 *   (issue #3765), as `orders` counts it: less what `payments` has recorded of the same difference.
 * - An order an operator marked refunded was refunded everything received —
 *   with nothing captured, its stored total; with a captured payment, what was
 *   captured (a refund settled by hand, e.g. after a refund anomaly). The mark
 *   is the larger of the refunds already recorded and what was received, never
 *   added to them, so nothing is counted twice.
 *
 * **Damages** withheld on a settled return (issue #2787, ruling Q-2) are paid
 * toward the debit note that documents them, outside VAT, and are left out of
 * what a VAT document states paid.
 *
 * **Paid** is received less refunded less those damages, and never below 0: a credit-limit top-up
 * for an order on credit terms reduces nothing that was paid.
 *
 * **A VAT invoice a correction follows** (issues #2754, #2787): the refund
 * of a complaint or a return settled before it is left out of both — of the refunds outside `payments`,
 * and of what `payments` recorded — so the invoice states paid what it
 * charges, and the correction after it states the refund. Out of what
 * `payments` recorded, per refund and whatever its settlement state: every
 * such gateway refund of a complaint is taken back, capped at what `payments`
 * recorded beyond the order's other gateway refunds — so a webhook that has
 * reflected another refund and not yet the complaint's shows no overpayment,
 * and a refund settled `pending_manual` and paid out later is never netted.
 */
export function invoicePaidPosition(input: InvoicePaidInput): InvoicePaidPosition {
  const deferred = (refund: OrderReturnRefund): boolean =>
    input.excludeAwaitingCorrection === true && refund.awaitingCorrection === true;
  // Issues #3757, #3764 — the part of a refund that only lowered the amount to pay, or a debt on a credit limit,
  // moved no money: it is less received, never a refund. `amountGivenBack` is the rest.
  const counted = input.returnRefunds.filter((refund) => !deferred(refund));
  // A money refund of a gateway order: the one kind `payments` can reflect. One paid out by hand is not on it (issue #3819).
  const throughGateway = (refund: OrderReturnRefund): boolean =>
    refund.resolutionType !== 'credit' && input.paymentKind === 'gateway' && refund.payout !== 'paid_out';
  // The complaint refunds of such an order, whatever their state: one still
  // waiting for a person may be paid out through the gateway later, and is
  // never the invoice's to net out either way (review of #2756).
  const deferredThroughGateway = moneySum(
    input.returnRefunds.filter((refund) => deferred(refund) && throughGateway(refund)).map(amountGivenBack),
  );
  // The order's other gateway refunds that `payments` may already reflect.
  const otherThroughGateway = moneySum(
    counted
      .filter((refund) => throughGateway(refund) && refund.settlementState !== 'failed')
      .map(amountGivenBack),
  );
  const outsidePayments = refundsOutsidePayments(counted, input.paymentKind);

  let received: string;
  let refunded: string;
  if (input.payments) {
    received = moneySum([input.payments.captured]);
    const recorded = refundedThroughPayments(input.payments.refunded, input.payments.reportedOfPaidByHand ?? '0.00', input.returnRefunds);
    // Of what `payments` recorded, the complaint refunds can be at most what
    // the order's other gateway refunds do not account for: the webhook may
    // have reflected another refund and not yet theirs, or theirs only later.
    const attributable = atLeastZero(moneyDifference(recorded, otherThroughGateway));
    const deferredRecorded =
      compareDecimals(deferredThroughGateway, attributable) < 0 ? deferredThroughGateway : attributable;
    refunded = moneySum([moneyDifference(recorded, deferredRecorded), outsidePayments, input.payments.returnedOutside ?? '0.00']);
  } else if (input.paymentStatus === 'paid') {
    received = totalLessLowered(input.orderTotal, input.returnRefunds);
    refunded = outsidePayments;
  } else if (input.paymentStatus === 'refunded') {
    // Paid, then refunded: received its stored total (the mark below refunds it).
    received = totalLessLowered(input.orderTotal, input.returnRefunds);
    refunded = outsidePayments;
  } else {
    received = '0.00';
    refunded = outsidePayments;
  }

  // An operator's mark that the order was refunded is a refund of everything
  // received, whichever way it was made — by hand after a refund anomaly, or a
  // transfer outside every module (owner ruling on PR #434). It is the larger of
  // what is already recorded and what was received, never their sum, so a
  // gateway refund already on the payment row is not counted twice.
  //
  // Issue #2787 — less the refunds deferred to the corrections that follow a
  // VAT invoice: those document them, so the mark refunds only what they do
  // not cover. A full gateway refund of an order returned in full before its
  // first invoice then leaves the invoice issued at full value and paid, and
  // its corrections take it to zero. A failed refund moved no money.
  if (input.paymentStatus === 'refunded') {
    // Issue #2787 (PR 3) — a deferred refund's damages too: the correction
    // credits them with the goods.
    const deferredTotal = moneySum(
      input.returnRefunds
        .filter((refund) => deferred(refund) && refund.settlementState !== 'failed')
        .flatMap((refund) => [amountGivenBack(refund), refund.damages ?? '0.00']),
    );
    const marked = atLeastZero(moneyDifference(received, deferredTotal));
    if (compareDecimals(refunded, marked) < 0) refunded = marked;
  }

  // Issue #2787 (PR 3, ruling Q-2) — damages withheld on a settled return were
  // set off against the refund and are documented by a debit note, outside
  // VAT: paid toward the note, never toward the VAT documents. A deferred
  // refund's are left in, with the refund, for the correction to credit; a
  // refund that failed withheld nothing.
  const damages = moneySum(
    counted.filter((refund) => refund.settlementState !== 'failed').map((refund) => refund.damages ?? '0.00'),
  );
  const gone = moneySum([refunded, ...counted.map(amountLowered)]);
  const kept = moneyDifference(moneyDifference(received, refunded), damages);
  return {
    paid: compareDecimals(kept, 0) > 0 ? kept : '0.00',
    refunded,
    // Something must actually have been refunded: a zero-total order (a 100 %
    // coupon, free delivery) has received and refunded nothing, and it is a
    // sale to document, not an order refunded in full (review of PR #434).
    // What a return lowered is no sale left either (issues #3757, #3764).
    refundedInFull:
      compareDecimals(gone, 0) > 0 &&
      compareDecimals(refunded, received) >= 0 &&
      compareDecimals(gone, input.orderTotal) >= 0,
  };
}

function atLeastZero(amount: string): string {
  return compareDecimals(amount, 0) > 0 ? amount : '0.00';
}
