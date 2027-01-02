import { describe, expect, it } from 'vitest';
import { offersPaymentRetry, paymentRetryDestination } from '../../lib/payment-retry';
import type { PaymentRetryResult } from '../../lib/api/payments';

/**
 * The buyer's "pay again" routing (issue #264).
 *
 * Two rules, and the first is the one that was actually missing. The order page
 * already knew an order was `awaiting_payment` and said so — "This order is
 * awaiting payment. Complete payment to proceed." — with no way to proceed, and
 * hid even that sentence once the order looked terminal. Every payment method
 * in the tree was then seeded `status_on_failure = 'cancelled'`, so a declined
 * card produced exactly that: a cancelled-looking order the buyer still owed
 * money on, with no control anywhere.
 *
 * Feature 085 changed both halves of that sentence — the shipped default is
 * `on_hold`, and a decline is recorded on the money axis as
 * `paymentStatus = 'failed'` — which is why the first case below is now
 * `failed` rather than a footnote. A predicate left at `=== 'awaiting_payment'`
 * would hide the control from every buyer whose card was actually declined,
 * which is the whole population it was built for.
 */

const result = (over: Partial<PaymentRetryResult> = {}): PaymentRetryResult => ({
  paymentId: 'p1',
  attemptNo: 2,
  opened: true,
  nextAction: { kind: 'none' },
  ...over,
});

describe('offersPaymentRetry', () => {
  /**
   * The buyer this control exists for: their card was declined, the ingress
   * wrote `failed`, and the order is sitting at the method's failure status
   * waiting for them. If this is red the "Pay again" button is invisible to
   * every declined buyer on every gateway.
   */
  it('offers a retry on a gateway order whose payment failed', () => {
    expect(
      offersPaymentRetry({ status: 'on_hold', paymentStatus: 'failed', paymentMethod: { kind: 'gateway' } }),
    ).toBe(true);
  });

  it('offers a retry on a gateway order that is still awaiting payment', () => {
    expect(
      offersPaymentRetry({ status: 'on_hold', paymentStatus: 'awaiting_payment', paymentMethod: { kind: 'gateway' } }),
    ).toBe(true);
  });

  it.each(['cancelled', 'completed'])('offers nothing on an order that is over (%s)', (status) => {
    for (const paymentStatus of ['awaiting_payment', 'failed']) {
      expect(offersPaymentRetry({ status, paymentStatus, paymentMethod: { kind: 'gateway' } })).toBe(false);
    }
  });

  // Issue #3757 — a new attempt would take the full total.
  it('offers nothing once a return lowered what is left to pay', () => {
    expect(
      offersPaymentRetry({ status: 'on_hold', paymentStatus: 'failed', paymentMethod: { kind: 'gateway' }, amountDue: { lowered: 100 } }),
    ).toBe(false);
  });

  // Issue #3886 — the platform decides whether the rest can be paid online.
  it('offers what a return left to pay when the platform says so, also on a completed order', () => {
    const rest = { paymentStatus: 'failed', paymentMethod: { kind: 'gateway' }, amountDue: { lowered: 100 } };
    expect(offersPaymentRetry({ ...rest, status: 'completed', restPayableOnline: true })).toBe(true);
    expect(offersPaymentRetry({ ...rest, status: 'completed', restPayableOnline: false })).toBe(false);
  });

  it('offers nothing once the order is paid', () => {
    expect(
      offersPaymentRetry({ status: 'on_hold', paymentStatus: 'paid', paymentMethod: { kind: 'gateway' } }),
    ).toBe(false);
  });

  /**
   * The money term is an allow-list of two, not a negation of `paid`. A
   * credit-limit order is `deferred` — unpaid, and drawn against the buyer's
   * limit inside the placement transaction, so the shop is already acting on
   * it — and a `refunded` order is settled in the other direction. A negation
   * would offer both a payment session that does not exist.
   */
  it('offers nothing for a payment settled by arrangement or reversed', () => {
    for (const paymentStatus of ['deferred', 'refunded']) {
      expect(offersPaymentRetry({ status: 'on_hold', paymentStatus, paymentMethod: { kind: 'gateway' } })).toBe(false);
    }
  });

  /**
   * The three offline kinds are `awaiting_payment` too, and for none of them is
   * there a session the buyer can open: a transfer and a cash-on-delivery order
   * settle out of band, and a credit-limit order is already drawn.
   */
  it('offers nothing for a method the buyer cannot pay online', () => {
    for (const kind of ['bank_transfer', 'pickup', 'credit_limit']) {
      for (const paymentStatus of ['awaiting_payment', 'failed']) {
        expect(offersPaymentRetry({ status: 'on_hold', paymentStatus, paymentMethod: { kind } })).toBe(false);
      }
    }
  });
});

describe('paymentRetryDestination', () => {
  it('sends the buyer back to the page of an attempt that is still open', () => {
    const url = 'https://psp.example/pay/1';
    expect(paymentRetryDestination(result({ opened: false, nextAction: { kind: 'redirect', url } }))).toBe(url);
  });

  it('sends the buyer to the gateway when the adapter returned one', () => {
    const target = paymentRetryDestination(
      result({ nextAction: { kind: 'redirect', url: 'https://psp.example/pay' } }),
    );
    expect(target).toBe('https://psp.example/pay');
  });

  /**
   * `specs/134-paid-module-extraction/` T041, ruling O-1(b) — the inline
   * payment step (`/checkout/pay` and the four forms it routed between) is a
   * paid fragment and is not in this repository. So the only destination this
   * platform can name is the one the adapter handed it, and there is exactly
   * one rule left: a redirect URL, or nowhere.
   *
   * `null` is the page's cue to say so rather than navigate; both call sites
   * fall back to the order page's own `?error=` sentence. A shop that copies an
   * inline gateway's fragment back in re-adds its step routing here — that is
   * the copy-paste cost §11.1 accepted, and it is written down in the fragment's
   * own notes rather than left to be discovered.
   */
  it('has no destination when the adapter opened no provider session', () => {
    for (const code of ['stripe_card', 'tpay_blik', 'payu_card', 'paypal_checkout', 'autopay_pbl']) {
      expect(paymentRetryDestination(result()), code).toBeNull();
    }
  });

  /**
   * A resumed attempt has no new provider session either. It is the *`redirect`
   * absence* that decides this, not `opened`, which is why the two are
   * asserted apart.
   */
  it('routes a resumed attempt nowhere, for the same reason', () => {
    expect(paymentRetryDestination(result({ opened: false }))).toBeNull();
  });

  it('hands back the adapter URL untouched, whatever it carries', () => {
    expect(
      paymentRetryDestination(
        result({ nextAction: { kind: 'redirect', url: 'https://psp.example/pay?o=o%201%26x' } }),
      ),
    ).toBe('https://psp.example/pay?o=o%201%26x');
  });
});
