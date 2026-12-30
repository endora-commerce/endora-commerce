import { describe, expect, it } from 'vitest';
import type { OrderReturnRefund } from '@endora-commerce/contracts';
import { invoicePaidPosition, type InvoicePaidInput } from './invoice-paid.js';

/**
 * Issue #428 points 1 and 6 — what an invoice records as paid, and whether the
 * order was refunded in full before it was invoiced (owner rulings of
 * 2026-10-24: paid = captured − refunded; no invoice for an order refunded in
 * full before invoicing). `specs/pricing/worked-examples.md` §10.17.
 */

function input(over: Partial<InvoicePaidInput>): InvoicePaidInput {
  return {
    orderTotal: '100.00',
    paymentStatus: 'paid',
    paymentKind: 'bank_transfer',
    payments: null,
    returnRefunds: [],
    ...over,
  };
}

const refund = (over: Partial<OrderReturnRefund>): OrderReturnRefund => ({
  resolutionType: 'refund',
  amount: '0.00',
  settlementState: 'issued',
  ...over,
});

describe('invoicePaidPosition — refunds through payments (#417)', () => {
  it('records what was captured less what was refunded from it', () => {
    expect(
      invoicePaidPosition(input({ paymentKind: 'gateway', payments: { captured: '100.00', refunded: '30.00' } })),
    ).toEqual({ paid: '70.00', refunded: '30.00', refundedInFull: false });
  });

  it('records the stored total for an order paid with nothing captured', () => {
    expect(invoicePaidPosition(input({}))).toEqual({ paid: '100.00', refunded: '0.00', refundedInFull: false });
  });

  it('records nothing for an order not paid', () => {
    expect(invoicePaidPosition(input({ paymentStatus: 'awaiting_payment' }))).toEqual({
      paid: '0.00',
      refunded: '0.00',
      refundedInFull: false,
    });
  });

  it('is refunded in full when the gateway refunds cover what was captured and the order', () => {
    expect(
      invoicePaidPosition(input({ paymentKind: 'gateway', payments: { captured: '100.00', refunded: '100.00' } })),
    ).toMatchObject({ paid: '0.00', refundedInFull: true });
  });
});

describe('invoicePaidPosition — a refund that a person sends (#3819)', () => {
  const hand = (payout: 'due' | 'paid_out', over: Partial<OrderReturnRefund> = {}) => refund({ amount: '300.00', settlementState: 'pending_manual', payout, ...over });
  const paid = (returnRefunds: OrderReturnRefund[], refunded = '0.00', reportedOfPaidByHand = '0.00', over: Partial<InvoicePaidInput> = {}) =>
    invoicePaidPosition(input({ orderTotal: '1000.00', paymentKind: 'gateway', returnRefunds, payments: { captured: '1000.00', refunded, reportedOfPaidByHand }, ...over }));

  it('counts it once the operator confirmed it, for a gateway order and for a transfer', () => {
    expect(paid([hand('due')])).toMatchObject({ paid: '1000.00', refunded: '0.00' });
    expect(paid([hand('paid_out')])).toMatchObject({ paid: '700.00', refunded: '300.00' });
    const transfer = { paymentKind: 'bank_transfer', payments: null };
    expect(paid([hand('due', { settlementState: 'issued' })], '0', '0', transfer)).toMatchObject({ paid: '1000.00' });
    expect(paid([hand('paid_out', { settlementState: 'issued' })], '0', '0', transfer)).toMatchObject({ paid: '700.00' });
  });

  it('counts it once when the provider reports the same money, beside a refund of its own', () => {
    const own = refund({ amount: '100.00' });
    expect(paid([hand('paid_out'), own], '100.00')).toMatchObject({ refunded: '400.00' });
    expect(paid([hand('paid_out'), own], '400.00', '300.00')).toMatchObject({ refunded: '400.00' });
  });

  it('leaves it to the correction that follows the invoice', () => {
    const waiting = hand('paid_out', { awaitingCorrection: true });
    const first = { excludeAwaitingCorrection: true };
    for (const [refunded, reported] of [['0.00', '0.00'], ['300.00', '300.00']] as const) {
      expect(paid([waiting], refunded, reported, first)).toMatchObject({ paid: '1000.00', refunded: '0.00' });
    }
  });
});

describe('invoicePaidPosition — a payment above the amount returns had lowered (#3765)', () => {
  it('takes off what an operator recorded as given back', () => {
    const returnRefunds = [refund({ amount: '300.00', amountDueLowered: '300.00' })];
    const paid = (returnedOutside?: string) =>
      invoicePaidPosition(input({ orderTotal: '1000.00', returnRefunds, payments: { captured: '1000.00', refunded: '0.00', ...(returnedOutside ? { returnedOutside } : {}) } }));
    expect(paid()).toMatchObject({ paid: '1000.00', refunded: '0.00' });
    expect(paid('300.00')).toMatchObject({ paid: '700.00', refunded: '300.00' });
  });
});

describe('invoicePaidPosition — a return that lowered a debt on a credit limit (#3764)', () => {
  const onCredit = (over: Partial<InvoicePaidInput>) =>
    invoicePaidPosition(input({ orderTotal: '1000.00', paymentKind: 'credit_limit', excludeAwaitingCorrection: true, ...over }));
  const returned = (amount: string, creditDebtLowered: string, over: Partial<OrderReturnRefund> = {}) =>
    refund({ amount, creditDebtLowered, awaitingCorrection: true, ...over });

  it.each(['refund', 'credit'] as const)('states paid what the customer paid, settled as a %s', (resolutionType) => {
    expect(onCredit({ returnRefunds: [returned('300.00', '300.00', { resolutionType })] })).toEqual({ paid: '700.00', refunded: '0.00', refundedInFull: false });
  });

  it('states what was paid when the order was paid in part and the return lowered only the rest of the debt', () => {
    // 800 paid, 200 owed: a return of 300 lowers 200 and gives back 100.
    const returnRefunds = [returned('300.00', '200.00')];
    expect(onCredit({ returnRefunds })).toMatchObject({ paid: '800.00', refunded: '0.00' });
    // Its correction issued already, or a proforma: less what went back.
    expect(onCredit({ returnRefunds, excludeAwaitingCorrection: false })).toMatchObject({ paid: '700.00', refunded: '100.00' });
  });

  it('counts the money of an order paid before its return as received', () => {
    expect(onCredit({ returnRefunds: [refund({ amount: '300.00', awaitingCorrection: true })] })).toMatchObject({ paid: '1000.00' });
  });

  it('states nothing paid while the debt is owed, and knows an order returned whole', () => {
    const owed = { paymentStatus: 'deferred', excludeAwaitingCorrection: false };
    expect(onCredit({ ...owed, returnRefunds: [returned('300.00', '300.00')] })).toEqual({ paid: '0.00', refunded: '0.00', refundedInFull: false });
    expect(onCredit({ ...owed, returnRefunds: [returned('1000.00', '1000.00')] })).toMatchObject({ paid: '0.00', refundedInFull: true });
  });
});

describe('invoicePaidPosition — refunds made outside payments (#428 point 1)', () => {
  it('states paid what was left to pay, when a return lowered it before the transfer came (#3757)', () => {
    expect(
      invoicePaidPosition(input({ returnRefunds: [refund({ amount: '30.00', amountDueLowered: '30.00' })] })),
    ).toEqual({ paid: '70.00', refunded: '0.00', refundedInFull: false });
  });

  describe('a return that lowered the amount to pay (#3757)', () => {
    const lowered = (over: Partial<OrderReturnRefund> = {}) => refund({ amount: '30.00', amountDueLowered: '30.00', ...over });
    const returned = { paid: '70.00', refunded: '0.00', refundedInFull: false };

    it.each(['bank_transfer', 'gateway'])('is less received, never a refund, on an order of %s marked as paid', (paymentKind) => {
      expect(invoicePaidPosition(input({ paymentKind, returnRefunds: [lowered()] }))).toEqual(returned);
      // Before the correction that follows the VAT invoice.
      const awaiting = [lowered({ awaitingCorrection: true })];
      expect(invoicePaidPosition(input({ paymentKind, returnRefunds: awaiting, excludeAwaitingCorrection: true }))).toEqual(returned);
    });

    it.each(['bank_transfer', 'gateway'])('leaves nothing paid once an order of %s is marked refunded', (paymentKind) => {
      const marked = { paymentKind, paymentStatus: 'refunded' };
      expect(invoicePaidPosition(input({ ...marked, returnRefunds: [lowered()] }))).toEqual({ paid: '0.00', refunded: '70.00', refundedInFull: true });
      // The invoice is issued at full value then, and its correction follows.
      expect(
        invoicePaidPosition(input({ ...marked, returnRefunds: [lowered({ awaitingCorrection: true })], excludeAwaitingCorrection: true })),
      ).toEqual({ paid: '0.00', refunded: '70.00', refundedInFull: false });
    });

    it('leaves a captured payment as it was, so what was paid above the amount due shows', () => {
      const captured = (amount: string, refunded = '0.00') => ({ paymentKind: 'gateway', payments: { captured: amount, refunded } });
      expect(invoicePaidPosition(input({ ...captured('100.00'), returnRefunds: [lowered()] })).paid).toBe('100.00');
      expect(invoicePaidPosition(input({ ...captured('70.00'), returnRefunds: [lowered()] })).paid).toBe('70.00');
      // A later return's refund through the gateway, waiting for its correction, is still taken back whole.
      expect(
        invoicePaidPosition(
          input({
            ...captured('70.00', '20.00'),
            returnRefunds: [lowered(), refund({ amount: '20.00', awaitingCorrection: true })],
            excludeAwaitingCorrection: true,
          }),
        ),
      ).toMatchObject({ paid: '70.00', refunded: '0.00' });
    });

    it.each([true, false])('is refunded in full with the money that was paid, whether marked so: %s', (marked) => {
      const returnRefunds = [lowered(), refund({ amount: '70.00' })];
      expect(invoicePaidPosition(input({ paymentStatus: marked ? 'refunded' : 'paid', returnRefunds }))).toEqual({
        paid: '0.00',
        refunded: '70.00',
        refundedInFull: true,
      });
    });

    it('states nothing paid when it lowered everything', () => {
      expect(invoicePaidPosition(input({ returnRefunds: [lowered({ amount: '100.00', amountDueLowered: '100.00' })] })).paid).toBe('0.00');
    });
  });

  it('deducts a manual bank-transfer refund of a settled return', () => {
    expect(
      invoicePaidPosition(input({ returnRefunds: [refund({ amount: '40.00' })] })),
    ).toEqual({ paid: '60.00', refunded: '40.00', refundedInFull: false });
  });

  it('deducts a credit-limit top-up of a settled return, whatever the payment method', () => {
    expect(
      invoicePaidPosition(
        input({
          paymentKind: 'gateway',
          payments: { captured: '100.00', refunded: '0.00' },
          returnRefunds: [refund({ resolutionType: 'credit', amount: '25.00' })],
        }),
      ),
    ).toEqual({ paid: '75.00', refunded: '25.00', refundedInFull: false });
  });

  it('does not count a gateway order’s refund twice: payments reports it', () => {
    // The settlement refunded 30.00 through the PSP, whose webhook recorded it on
    // the payment: the returns row and the payment row are one refund.
    expect(
      invoicePaidPosition(
        input({
          paymentKind: 'gateway',
          payments: { captured: '100.00', refunded: '30.00' },
          returnRefunds: [refund({ amount: '30.00' })],
        }),
      ),
    ).toEqual({ paid: '70.00', refunded: '30.00', refundedInFull: false });
  });

  it('does not count a refund still waiting for a person, or a credit nothing applied', () => {
    expect(
      invoicePaidPosition(
        input({
          returnRefunds: [
            refund({ amount: '40.00', settlementState: 'pending_manual' }),
            refund({ resolutionType: 'credit', amount: '10.00', settlementState: 'pending_manual' }),
          ],
        }),
      ),
    ).toEqual({ paid: '100.00', refunded: '0.00', refundedInFull: false });
  });

  it('is refunded in full when manual refunds return the whole order', () => {
    expect(
      invoicePaidPosition(input({ returnRefunds: [refund({ amount: '60.00' }), refund({ amount: '40.00' })] })),
    ).toEqual({ paid: '0.00', refunded: '100.00', refundedInFull: true });
  });

  it('is refunded in full when a gateway refund and a store credit together return the whole order', () => {
    expect(
      invoicePaidPosition(
        input({
          paymentKind: 'gateway',
          payments: { captured: '100.00', refunded: '70.00' },
          returnRefunds: [refund({ amount: '70.00' }), refund({ resolutionType: 'credit', amount: '30.00' })],
        }),
      ),
    ).toEqual({ paid: '0.00', refunded: '100.00', refundedInFull: true });
  });

  it('reads an order an operator marked refunded, with nothing captured, as refunded in full — once', () => {
    expect(invoicePaidPosition(input({ paymentStatus: 'refunded' }))).toEqual({
      paid: '0.00',
      refunded: '100.00',
      refundedInFull: true,
    });
    // The manual refund of a settled return is part of that same refund, not a second one.
    expect(
      invoicePaidPosition(input({ paymentStatus: 'refunded', returnRefunds: [refund({ amount: '100.00' })] })),
    ).toEqual({ paid: '0.00', refunded: '100.00', refundedInFull: true });
  });
});

describe('invoicePaidPosition — on account (#428 point 6)', () => {
  it('records nothing paid for an order on credit terms, which is unpaid by arrangement', () => {
    expect(invoicePaidPosition(input({ paymentStatus: 'deferred', paymentKind: 'credit_limit' }))).toEqual({
      paid: '0.00',
      refunded: '0.00',
      refundedInFull: false,
    });
  });

  it('records paid 0 when the captured part was refunded in full and the on-account part is outstanding', () => {
    // 100.00 order: 40.00 captured by card and refunded, 60.00 on account. The
    // buyer keeps nothing paid and still owes the 60.00 on account, so paid 0 is
    // right — and the refunds (40.00) do not cover the order, so it is invoiced.
    expect(
      invoicePaidPosition(
        input({
          paymentStatus: 'deferred',
          paymentKind: 'gateway',
          payments: { captured: '40.00', refunded: '40.00' },
        }),
      ),
    ).toEqual({ paid: '0.00', refunded: '40.00', refundedInFull: false });
  });

  it('never records a negative paid amount when a store credit exceeds what was paid', () => {
    // On account, nothing paid, a return of 30.00 credited back to the credit limit.
    expect(
      invoicePaidPosition(
        input({
          paymentStatus: 'deferred',
          paymentKind: 'credit_limit',
          returnRefunds: [refund({ resolutionType: 'credit', amount: '30.00' })],
        }),
      ),
    ).toEqual({ paid: '0.00', refunded: '30.00', refundedInFull: false });
  });
});

describe('invoicePaidPosition — a zero-total order (review of PR #434)', () => {
  it('invoices a zero-total order with nothing paid: nothing was refunded', () => {
    // A 100 % coupon with free delivery: received 0.00, refunded 0.00. "Refunded
    // in full" needs a refund that happened; none did, so the sale is invoiced.
    expect(invoicePaidPosition(input({ orderTotal: '0.00', paymentStatus: 'paid' }))).toEqual({
      paid: '0.00',
      refunded: '0.00',
      refundedInFull: false,
    });
    expect(invoicePaidPosition(input({ orderTotal: '0.00', paymentStatus: 'awaiting_payment' }))).toMatchObject({
      refundedInFull: false,
    });
  });

  it('invoices a zero-total order an operator marked refunded: there was no money to return', () => {
    // The mark says the order's total was refunded, and that total is 0.00: no
    // money moved either way, so nothing was refunded and the sale (goods given
    // free) is still documented — paid 0.00, due 0.00.
    expect(invoicePaidPosition(input({ orderTotal: '0.00', paymentStatus: 'refunded' }))).toEqual({
      paid: '0.00',
      refunded: '0.00',
      refundedInFull: false,
    });
  });
});

describe('invoicePaidPosition — a captured order marked refunded by hand (owner ruling on PR #434)', () => {
  it('counts the mark as a refund of everything received', () => {
    // Captured 100.00 by the gateway, refunded by hand after a refund anomaly:
    // the payment row records nothing, the operator's mark says refunded.
    expect(
      invoicePaidPosition(
        input({ paymentStatus: 'refunded', paymentKind: 'gateway', payments: { captured: '100.00', refunded: '0.00' } }),
      ),
    ).toEqual({ paid: '0.00', refunded: '100.00', refundedInFull: true });
  });

  it('does not add a gateway refund already on the payment row to the mark', () => {
    // 100.00 refunded through the gateway (which also marks the order refunded):
    // one refund, not two.
    expect(
      invoicePaidPosition(
        input({ paymentStatus: 'refunded', paymentKind: 'gateway', payments: { captured: '100.00', refunded: '100.00' } }),
      ),
    ).toEqual({ paid: '0.00', refunded: '100.00', refundedInFull: true });
  });

  it('takes the larger of the recorded refunds and what was received, never their sum', () => {
    // 30.00 refunded through the gateway, 10.00 credited by a return, then the
    // rest refunded by hand and the order marked refunded: 100.00 refunded.
    expect(
      invoicePaidPosition(
        input({
          paymentStatus: 'refunded',
          paymentKind: 'gateway',
          payments: { captured: '100.00', refunded: '30.00' },
          returnRefunds: [refund({ resolutionType: 'credit', amount: '10.00' })],
        }),
      ),
    ).toEqual({ paid: '0.00', refunded: '100.00', refundedInFull: true });
  });
});

/**
 * Issue #2754 (owner ruling Q2 = A) — a complaint refunded before the order's
 * first VAT invoice is documented by the correction issued straight after it,
 * so that invoice, issued at full value, does not net the refund out of what
 * was paid. A proforma still does.
 */
describe('invoicePaidPosition — a complaint whose correction waits for the invoice (#2754)', () => {
  const awaiting = (over: Partial<OrderReturnRefund>): OrderReturnRefund => refund({ awaitingCorrection: true, ...over });

  it('leaves a refund made outside payments in the paid total of a VAT invoice', () => {
    expect(
      invoicePaidPosition(
        input({
          returnRefunds: [awaiting({ amount: '12.30' }), refund({ amount: '20.00' })],
          excludeAwaitingCorrection: true,
        }),
      ),
    ).toEqual({ paid: '80.00', refunded: '20.00', refundedInFull: false });
  });

  it('leaves a gateway refund in the paid total of a VAT invoice, never below nothing refunded', () => {
    expect(
      invoicePaidPosition(
        input({
          paymentKind: 'gateway',
          payments: { captured: '100.00', refunded: '42.30' },
          returnRefunds: [awaiting({ amount: '12.30' }), refund({ amount: '30.00' })],
          excludeAwaitingCorrection: true,
        }),
      ),
    ).toEqual({ paid: '70.00', refunded: '30.00', refundedInFull: false });
    // The gateway's webhook has not reflected it yet: nothing to take back.
    expect(
      invoicePaidPosition(
        input({
          paymentKind: 'gateway',
          payments: { captured: '100.00', refunded: '0.00' },
          returnRefunds: [awaiting({ amount: '12.30' })],
          excludeAwaitingCorrection: true,
        }),
      ),
    ).toEqual({ paid: '100.00', refunded: '0.00', refundedInFull: false });
  });

  // Review of #2756, point 2 (a) — the gateway reflected another refund, not
  // yet the complaint's: none of what `payments` recorded is the complaint's,
  // so nothing is taken back and no overpayment appears.
  it('takes back from what payments recorded only what can be the deferred refund', () => {
    expect(
      invoicePaidPosition(
        input({
          paymentKind: 'gateway',
          payments: { captured: '100.00', refunded: '30.00' },
          returnRefunds: [awaiting({ amount: '12.30' }), refund({ amount: '30.00' })],
          excludeAwaitingCorrection: true,
        }),
      ),
    ).toEqual({ paid: '70.00', refunded: '30.00', refundedInFull: false });
  });

  // Point 2 (b) — a complaint refund still waiting for a person when settled,
  // paid out through the gateway later: deferred whatever its state, so the
  // reduction is never both netted here and corrected after.
  it('defers a refund waiting for a person, before and after the gateway reflects it', () => {
    const pending = awaiting({ amount: '12.30', settlementState: 'pending_manual' });
    expect(
      invoicePaidPosition(
        input({
          paymentKind: 'gateway',
          payments: { captured: '100.00', refunded: '0.00' },
          returnRefunds: [pending],
          excludeAwaitingCorrection: true,
        }),
      ),
    ).toEqual({ paid: '100.00', refunded: '0.00', refundedInFull: false });
    expect(
      invoicePaidPosition(
        input({
          paymentKind: 'gateway',
          payments: { captured: '100.00', refunded: '12.30' },
          returnRefunds: [pending],
          excludeAwaitingCorrection: true,
        }),
      ),
    ).toEqual({ paid: '100.00', refunded: '0.00', refundedInFull: false });
  });

  it('nets it out of a proforma, which shows the reduction', () => {
    expect(invoicePaidPosition(input({ returnRefunds: [awaiting({ amount: '12.30' })] }))).toEqual({
      paid: '87.70',
      refunded: '12.30',
      refundedInFull: false,
    });
  });
});

/**
 * Issue #2787 — a full gateway refund marks the order `refunded`, and the mark
 * was the larger of what was recorded and everything received. With the
 * return refunds deferred to the corrections that follow a full-value VAT
 * invoice, the mark is capped by them: it refunds only what is not deferred,
 * so an order returned in full before its first VAT invoice is invoiced, not
 * refused as refunded in full.
 */
describe('invoicePaidPosition — the refunded mark and the deferred refunds (#2787)', () => {
  const awaiting = (over: Partial<OrderReturnRefund>): OrderReturnRefund => refund({ awaitingCorrection: true, ...over });

  it('does not count a deferred gateway refund through the mark on a VAT invoice', () => {
    expect(
      invoicePaidPosition(
        input({
          paymentStatus: 'refunded',
          paymentKind: 'gateway',
          payments: { captured: '100.00', refunded: '100.00' },
          returnRefunds: [awaiting({ amount: '100.00' })],
          excludeAwaitingCorrection: true,
        }),
      ),
    ).toEqual({ paid: '100.00', refunded: '0.00', refundedInFull: false });
  });

  it('counts through the mark only what the deferred refunds do not cover', () => {
    expect(
      invoicePaidPosition(
        input({
          paymentStatus: 'refunded',
          paymentKind: 'gateway',
          payments: { captured: '110.00', refunded: '110.00' },
          returnRefunds: [awaiting({ amount: '80.00' }), awaiting({ amount: '20.00' })],
          excludeAwaitingCorrection: true,
          orderTotal: '110.00',
        }),
      ),
    ).toEqual({ paid: '100.00', refunded: '10.00', refundedInFull: false });
  });

  it('keeps the mark whole when nothing is deferred, and on a proforma', () => {
    expect(
      invoicePaidPosition(
        input({
          paymentStatus: 'refunded',
          paymentKind: 'gateway',
          payments: { captured: '100.00', refunded: '100.00' },
          returnRefunds: [awaiting({ amount: '100.00' })],
        }),
      ),
    ).toEqual({ paid: '0.00', refunded: '100.00', refundedInFull: true });
  });

  it('caps the mark of an order paid with nothing captured the same way', () => {
    expect(
      invoicePaidPosition(
        input({
          paymentStatus: 'refunded',
          returnRefunds: [awaiting({ amount: '100.00', settlementState: 'issued' })],
          excludeAwaitingCorrection: true,
        }),
      ),
    ).toEqual({ paid: '100.00', refunded: '0.00', refundedInFull: false });
  });
});

/**
 * Issue #2787 (PR 3, ruling Q-2) — damages withheld on a return are settled by
 * set-off against the refund and documented by a debit note, outside VAT: the
 * buyer paid them toward the note, never toward the VAT documents. So what an
 * invoice states paid leaves them out, as it leaves the refund out, and the
 * invoice less its corrections is what was paid less what was refunded less
 * the damages.
 */
describe('invoicePaidPosition — damages withheld are paid toward the debit note (#2787, Q-2)', () => {
  it('leaves the damages of a settled return out of what an invoice states paid, and out of what was refunded', () => {
    expect(invoicePaidPosition(input({ returnRefunds: [refund({ amount: '70.00', damages: '20.00' })] }))).toEqual({
      paid: '10.00',
      refunded: '70.00',
      refundedInFull: false,
    });
  });

  it('does so for a gateway order too, whatever payments recorded of the refund', () => {
    expect(
      invoicePaidPosition(
        input({
          paymentKind: 'gateway',
          payments: { captured: '100.00', refunded: '70.00' },
          returnRefunds: [refund({ amount: '70.00', damages: '20.00' })],
        }),
      ),
    ).toEqual({ paid: '10.00', refunded: '70.00', refundedInFull: false });
  });

  it('leaves both in the paid total of a VAT invoice whose correction follows it', () => {
    expect(
      invoicePaidPosition(
        input({ returnRefunds: [refund({ amount: '70.00', damages: '20.00', awaitingCorrection: true })], excludeAwaitingCorrection: true }),
      ),
    ).toEqual({ paid: '100.00', refunded: '0.00', refundedInFull: false });
  });

  it('counts through the refunded mark only what the deferred refunds and their damages do not cover', () => {
    expect(
      invoicePaidPosition(
        input({
          paymentStatus: 'refunded',
          returnRefunds: [refund({ amount: '70.00', damages: '20.00', awaitingCorrection: true })],
          excludeAwaitingCorrection: true,
        }),
      ),
    ).toEqual({ paid: '90.00', refunded: '10.00', refundedInFull: false });
  });

  it('counts no damages of a refund that failed', () => {
    expect(
      invoicePaidPosition(input({ returnRefunds: [refund({ amount: '70.00', damages: '20.00', settlementState: 'failed' })] })),
    ).toEqual({ paid: '100.00', refunded: '0.00', refundedInFull: false });
  });
});
