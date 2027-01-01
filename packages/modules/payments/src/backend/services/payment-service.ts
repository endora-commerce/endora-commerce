import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, compareDecimals, type OrderReadPort, isUuidShape } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import type { OrderPaymentStatusLockPort } from '@endora-commerce/mod-orders/ports';
import { Payment } from '../entities/payment.entity.js';
import { isGatewayUrl } from '../domain/gateway-url.js';
import { paymentsErrorCodes } from '../../manifest.js';
import { amountChanged, notDue } from './payment-attempt-close-service.js';

/**
 * The two things "open a retry" can mean, kept apart because they are the
 * difference between contacting a provider and not (issue #264).
 *
 * `opened: true` is a new attempt row — the previous one had failed, so the
 * next `attemptNo` is the record a fresh provider session will settle.
 * `opened: false` is the attempt that was already open being handed back
 * unchanged: a second click, a reload, a buyer returning to a payment they
 * walked away from. The caller must not start a provider session for it.
 */
export interface OpenRetryResult {
  payment: Payment;
  opened: boolean;
}

/** What a retry asks for once returns lowered the order (issue #3886). */
export interface RetryTerms {
  /** What is left to pay, `null` when no return lowered it: the attempt then takes what the latest one took. */
  readonly amountDue?: () => Promise<number | null>;
  /** The most the payer agreed to. */
  readonly atMost?: number | undefined;
}

/**
 * PaymentService (feature 034, FR-024) — opens retry Payments. The first
 * Payment of an order is created by OrderService.placeOrder; a retry opens a
 * new row against the same order with the next `attemptNo`, leaving prior
 * (failed) attempts intact so the admin can see the full history.
 *
 * **A fresh attempt row is what makes a gateway able to start over**
 * (issue #264), which is why the customer-facing retry runs through here rather
 * than re-driving the failed row. Every gateway keys its own object on this
 * platform's payment id: PayU sends it as `extOrderId`, which must be unique
 * per POS; TPay resolves the newest `tpay_transactions` row for the order;
 * Stripe records a `stripe_payment_intents` mapping per payment. Re-using the
 * failed attempt asks all four to open a second session against an identifier
 * they have already spent.
 */
export class PaymentService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly orderRead: OrderReadPort,
    private readonly orderLock: OrderPaymentStatusLockPort,
  ) {}

  /**
   * Resolve the order every method below is keyed on, through its owner.
   *
   * `Payment` is `@GlobalEntity` — no organization column, no filter — so
   * `em.find(Payment, { orderId })` answers for every order on the platform.
   * `Order` is `@OrgScoped`, and `orderReadPort.findById` goes through a
   * filtered EntityManager, so this read is the whole tenant boundary for an
   * order-keyed payment operation: an assignment-scoped administrator gets
   * `null` for an order outside their organizations and the caller stops here.
   *
   * It sits in the service rather than in the two admin route handlers on
   * purpose. A route-level guard protects the routes that exist on the day it
   * is written; this one protects the next caller too, and both of the routes
   * that shipped without it were written by someone who had no reason to know
   * the child carried no filter.
   *
   * The buyer's own retry (`PaymentRetryService`) reads and authorises the
   * order before it gets here, so for that path this is a second read of a row
   * the identity map already holds — deliberately not optimised away, because
   * the guarantee must not depend on which caller arrives.
   *
   * 404 rather than 403, matching the order-keyed routes in `orders`: an
   * out-of-scope order must not be distinguishable from one that is not there.
   */
  async #assertOrderInScope(orderId: string): Promise<void> {
    const order = await this.orderRead.findById(orderId);
    if (!order) {
      throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    }
  }

  /**
   * The next attempt for `orderId`, opening one only when the latest has
   * failed.
   *
   * The order's row is locked before its latest attempt is read, as a reported
   * success and a close lock it, so two callers racing on the same order
   * serialise here and the second sees what the first wrote: a buyer
   * double-clicking gets one new attempt, not two. A lock on the attempt alone
   * does not do that: the second caller waits for the row it already chose, and
   * then reads that one instead of the newer.
   *
   * What returns left to pay is read under that lock as well, because a return settles under it
   * (issue #3886). An open attempt of another amount is refused here, never handed back.
   */
  async openRetry(orderId: string, terms: RetryTerms = {}): Promise<OpenRetryResult> {
    // command-coverage-ignore: opens a new payment attempt after a failure —
    // checkout retry mechanics; the order/payment status transition is audited in
    // the orders flow.
    await this.#assertOrderInScope(orderId);
    const em = this.emFactory();
    return em.transactional(async (tx) => {
      await this.orderLock.lockPaymentRecorded(tx, orderId);
      const latest = await tx.findOne(
        Payment,
        { orderId },
        { orderBy: { attemptNo: 'desc' }, lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
      );
      if (!latest) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'No payment exists for this order to retry.');
      }
      // The payment's own state refuses the retry: a code each, where all
      // three were `VALIDATION_FAILED` (issue #630). `PAYMENT_ALREADY_PAID` is
      // shared with the settlement ingress, and its token says which caller.
      if (latest.status === 'paid') {
        throw new HttpError(409, paymentsErrorCodes.PAYMENT_ALREADY_PAID, 'Order is already paid; nothing to retry.', {
          code: 'retry',
          orderId,
          paymentId: latest.id,
          status: latest.status,
        });
      }
      if (latest.status === 'refunded' || latest.status === 'partially_refunded') {
        throw new HttpError(
          409,
          paymentsErrorCodes.PAYMENT_REFUNDED,
          'This payment has been refunded; it cannot be retried.',
          { orderId, paymentId: latest.id, status: latest.status },
        );
      }
      if (latest.status === 'deferred') {
        throw new HttpError(
          409,
          paymentsErrorCodes.PAYMENT_SETTLED_OUT_OF_BAND,
          'This order is settled out of band; there is nothing to retry.',
          { orderId, paymentId: latest.id },
        );
      }
      const due = (await terms.amountDue?.()) ?? null;
      const amount = due === null ? latest.amount : String(due);
      if (due !== null && due <= 0) throw notDue();
      const outdated = latest.status === 'awaiting_payment' && compareDecimals(latest.amount, amount) !== 0;
      if (outdated || (terms.atMost !== undefined && compareDecimals(amount, terms.atMost) > 0)) throw amountChanged();
      // Still open: hand back the attempt that exists rather than opening a
      // second one beside it. Two live attempts for one order is two provider
      // objects that can both settle.
      if (latest.status === 'awaiting_payment') {
        return { payment: latest, opened: false };
      }
      const next = tx.create(Payment, {
        orderId,
        paymentMethodId: latest.paymentMethodId,
        amount,
        currency: latest.currency,
        attemptNo: latest.attemptNo + 1,
      });
      await tx.persist(next).flush();
      return { payment: next, opened: true };
    });
  }

  /**
   * Close an attempt whose provider session could not be started.
   *
   * The compensating half of {@link openRetry}: the row is written before the
   * adapter is asked (the adapter needs its id), so an adapter that throws
   * would otherwise leave an `awaiting_payment` attempt no provider knows
   * about — and the next retry would *resume* that phantom instead of opening a
   * real one. Marking it failed puts the order back where the buyer can try
   * again.
   */
  async failAttempt(paymentId: string, reason: string): Promise<void> {
    // command-coverage-ignore: closes an attempt whose provider session never
    // started, so the buyer's next retry opens a real one — the same retry
    // mechanics `openRetry` above is exempted for.
    const em = this.emFactory();
    await em.transactional(async (tx) => {
      if (!isUuidShape(paymentId)) return;
      const payment = await tx.findOne(Payment, { id: paymentId });
      if (!payment || payment.status !== 'awaiting_payment') return;
      payment.status = 'failed';
      payment.failureReason = reason;
      await tx.flush();
    });
  }

  /** Keep where the gateway takes an attempt's payment, while that attempt is open. */
  async keepGatewayUrl(paymentId: string, url: string): Promise<void> {
    if (!isGatewayUrl(url)) return;
    // command-coverage-ignore: part of opening the attempt, as `openRetry` above. The address is
    // kept out of the audit log on purpose.
    await this.emFactory().nativeUpdate(
      Payment,
      { id: paymentId, status: 'awaiting_payment' },
      { gatewayUrl: url },
    );
  }

  /** Forget the gateway addresses of an order that is over: nobody pays it any more. */
  async forgetGatewayUrls(orderId: string): Promise<void> {
    // command-coverage-ignore: clears an address nobody may use any more; it changes nothing an
    // operator or a buyer sees, and the order's own transition is audited in the orders flow.
    await this.emFactory().nativeUpdate(
      Payment,
      { orderId, gatewayUrl: { $ne: null } },
      { gatewayUrl: null },
    );
  }

  /**
   * The order's own payment status, beside its attempts: an operator who marks
   * an order paid changes the order and no attempt (issue #3838).
   */
  async orderPaymentState(orderId: string): Promise<{ paymentStatus: string; changedAt: Date | null }> {
    const order = await this.orderRead.findById(orderId);
    if (!order) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    // Every change made on the order itself runs the Command this names; `null` when none did, or
    // the entry is no longer kept.
    const entry = await this.emFactory().findOne(
      AuditLogEntry,
      { objectType: 'order', objectId: orderId, action: 'order.payment_status_transition' },
      { orderBy: { actedAt: 'desc' } },
    );
    return { paymentStatus: order.paymentStatus, changedAt: entry?.actedAt ?? null };
  }

  async listForOrder(orderId: string): Promise<Payment[]> {
    await this.#assertOrderInScope(orderId);
    const em = this.emFactory();
    return em.find(Payment, { orderId }, { orderBy: { attemptNo: 'asc' } });
  }
}
