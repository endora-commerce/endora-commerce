import { randomUUID } from 'crypto';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  ORDER_STATUS_CANCELLED,
  ORDER_STATUS_ON_HOLD,
  compareDecimals,
  decimalText,
  hasAtMostTwoDecimals,
  roundHalfUp,
  settlementMismatchesOf,
  type ReceivePayment,
  type RefundAnomaly,
  type ReceivePaymentSettlementMismatch,
} from '@endora-commerce/contracts';
import type {
  OrderAmountDueReadPort,
  OrderCommandPort,
  OrderTransitionOutcome,
  PaymentMethodReadPort,
} from '@endora-commerce/contracts';
import type { EventBase, EventBus } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { Payment } from '../entities/payment.entity.js';
import { refundReportsOf, reportRefundAnomaly, withRefundAnomalies } from '../domain/refund-anomalies.js';
import type { RefundAnomalyAnnouncer } from './refund-anomaly-notifier.js';
import { paymentsErrorCodes } from '../../manifest.js';
import { RECEIVED_AFTER_KEY } from './payment-read-port.js';
import type { SecondPaymentBell, UnexpectedPayment } from './second-payment-bell.js';
/**
 * The one cross-module type this handler names, and the seam feature 075 kept
 * here **permanently** (D-78 point 2) — now expressed as the owner's own
 * published interface rather than as its entity class (feature 080, T048;
 * D-169).
 *
 * `payments.order_id` carries a declared foreign key into `orders.id`
 * (`payments_order_fk`, `on delete restrict`), so this is a genuinely
 * co-transactional seam: a gateway callback moves the payment row and the
 * order's `paymentStatus` in one `em.transactional`, and either both land or
 * neither does. D-78 rules that such a seam keeps the caller's `EntityManager`
 * and is *declared* — `orders` is in this module's manifest `dependencies` (the
 * FK already required it), the ledger entry names the constraint, and this
 * comment says which transaction the write runs in.
 *
 * **What T048 changed is who writes the statement, and nothing else.** It used
 * to be `tx.findOne(Order, …)` here, followed by an assignment onto the managed
 * entity — this module holding another module's aggregate open on a transaction
 * it controls, free to move any column of it. It is now
 * `orderPaymentStatusApplyPort.applyPaymentStatus(tx, …)`: the same transaction,
 * the same constraint, the same one column, written by the module that owns the
 * table and answered with a published record. D-168 leaves a packaged `orders`
 * no entity class for a stranger to name, which is why the conversion had to
 * happen before `orders` moves; the foreign key needs the **table** and never
 * the class (D-169), so `payments_order_fk` is untouched.
 *
 * **The lifecycle half of that seam is gone since feature 085 Phase D**, and
 * the ruling is unaffected by its going. `order.status` was written here too,
 * on the same `tx` — a *transition*, with a graph, guards, an audit entry and
 * side-effects, none of which a column assignment performs. It moved to
 * `orderCommandPort`, called after this transaction has committed. What is
 * left in the transaction is the money axis, `order.paymentStatus`, which is
 * the column `payments_order_fk` genuinely holds together with the payment row.
 *
 * **It is the only import left, and the other two went because their blocker
 * did.** They were held open by a sentence that had stopped being true: that
 * `stripe`, `payu`, `tpay` and `autopay` each construct this handler
 * themselves, so its constructor could not take a port none of them can build.
 * All four resolve `receivePaymentPort` today and the one construction left is
 * in `payments/backend.ts`, where `ctx` is in hand — so the payment-method read
 * is `paymentMethodReadPort` and the lifecycle write is `orderCommandPort`.
 * Neither shares the constraint above: the method read is a read of a row this
 * transaction never writes (no FK obliges it to be co-transactional, and the
 * identical read is a port in `shipments`' twin handler), and the transition
 * runs **after** the commit, for the reason the port's own contract gives.
 */
import type { OrderPaymentStatusApplied, OrderPaymentStatusApplyPort, OrderPaymentStatusLockPort, OrderPaymentSettlementEffectsPort } from '@endora-commerce/mod-orders/ports';
/**
 * Re-exported so `backend.ts` names its own module for the same type. One seam,
 * one ledger entry: a second import specifier in the composition file would be
 * a second crossing of a boundary that has exactly one reason to be crossed,
 * and the reason is stated above. `orders` does the same for the two
 * `EntityManager`-taking interfaces it reads.
 */
export type { OrderPaymentStatusApplyPort, OrderPaymentSettlementEffectsPort };

export interface PaymentEvents extends Record<string, EventBase> {
  'payment.received.v1': EventBase & {
    orderId: string;
    paymentId: string;
    adapter: string;
    externalReference: string | null;
    attemptNo: number;
  };
  'payment.failed.v1': EventBase & {
    orderId: string;
    paymentId: string;
    adapter: string;
    failureReason: string | null;
    attemptNo: number;
  };
  'payment.refunded.v1': EventBase & {
    orderId: string;
    paymentId: string;
    refundedAmount: number;
    currency: string;
    fullyRefunded: boolean;
    externalRefundId: string | null;
  };
}
export type PaymentEventBus = EventBus<PaymentEvents>;

export interface ReceivePaymentResult {
  paymentId: string;
  status: Payment['status'];
  /**
   * Where the order stands once the ingress is done with it, which since
   * feature 085 Phase D is the lifecycle's answer rather than this handler's:
   * the target the method configured when the graph permitted it, the order's
   * unchanged status when it did not, and `null` when the ingress asked for no
   * move at all (a repeated settlement, or a method with no status configured).
   */
  orderStatus: string | null;
  idempotent: boolean;
  /**
   * Present only when a success was not applied because its reported amount or
   * currency differs from what the attempt was owed (see
   * `ReceivePaymentSettlementMismatch` in `@endora-commerce/contracts`).
   */
  settlementMismatch?: ReceivePaymentSettlementMismatch;
}

/** Where a differing settlement is kept on the attempt, beside `refundAnomaly`. */
export const SETTLEMENT_MISMATCH_KEY = 'settlementMismatch';
/** Every difference, oldest first; the key above keeps the latest (issue #3765). */
export const SETTLEMENT_MISMATCHES_KEY = 'settlementMismatches';
/** A provider that repeats itself with ever different amounts must not grow the row without end. */
const SETTLEMENT_MISMATCHES_KEPT = 20;

/**
 * Compare what a provider reported settling with what the attempt was owed.
 *
 * Only what was reported is compared, so a gateway that reports neither field
 * is applied as before. The amount is compared exactly on its decimal digits
 * and never rounded (`specs/conventions/pricing.md`: an amount an integration
 * reports with more than two places is not rounded), so `100.004` does not
 * equal the stored `100.00`; trailing zeros are not significant. A currency
 * code is compared case-insensitively, since providers differ in case.
 *
 * `due` is what is left to pay for an order whose returns lowered it (issue #3757): the report is
 * then compared with it. A payment opened before the return still takes the first amount, so that
 * one is a match too.
 *
 * Answers `null` on a match.
 */
function settlementDifference(
  payment: Payment,
  input: ReceivePayment,
  due: string | null,
): Omit<ReceivePaymentSettlementMismatch, 'recordedAt'> | null {
  const notifiedAmount = input.amount === undefined ? null : decimalText(input.amount);
  const notifiedCurrency = input.currency === undefined ? null : input.currency;
  const amountDiffers =
    notifiedAmount !== null &&
    compareDecimals(notifiedAmount, payment.amount) !== 0 &&
    (due === null || compareDecimals(notifiedAmount, due) !== 0);
  const currencyDiffers =
    notifiedCurrency !== null && notifiedCurrency.toUpperCase() !== payment.currency.toUpperCase();
  if (!amountDiffers && !currencyDiffers) return null;
  return {
    amountDiffers,
    currencyDiffers,
    expectedAmount: due ?? payment.amount,
    expectedCurrency: payment.currency,
    notifiedAmount,
    notifiedCurrency,
    externalReference: input.externalReference ?? null,
  };
}

/** What was reported in another amount stays on record, whatever comes later: that money arrived somewhere (issue #3765). */
function mismatchesKept(details: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return Object.fromEntries(
    [SETTLEMENT_MISMATCH_KEY, SETTLEMENT_MISMATCHES_KEY].filter((key) => details?.[key] !== undefined).map((key) => [key, details![key]]),
  );
}

/** A settlement's details take the place of the attempt's; what it keeps of its anomalies stays. Answers the new ones. */
function settledDetails(payment: Payment, details: Record<string, unknown>): readonly RefundAnomaly[] {
  const written = withRefundAnomalies(payment.providerDetails, details);
  payment.providerDetails = { ...mismatchesKept(payment.providerDetails), ...written.details };
  return written.added;
}

/** A settlement that is not applied writes none of its details, but a refund reported with them is kept. */
function keepRefundReports(payment: Payment, details: Record<string, unknown> | undefined): { added: readonly RefundAnomaly[]; changed: boolean } {
  const written = withRefundAnomalies(payment.providerDetails, refundReportsOf(details));
  if (written.changed) payment.providerDetails = { ...(payment.providerDetails ?? {}), ...written.details };
  return written;
}

/** Whether the attempt already carries this very difference (a repeated notification). */
function sameDifference(
  recorded: unknown,
  difference: Omit<ReceivePaymentSettlementMismatch, 'recordedAt'>,
): recorded is ReceivePaymentSettlementMismatch {
  if (!recorded || typeof recorded !== 'object') return false;
  const r = recorded as Record<string, unknown>;
  return (Object.keys(difference) as Array<keyof typeof difference>).every((key) => r[key] === difference[key]);
}

/**
 * The one message this handler logs, as little of a logger as it needs.
 *
 * `ctx.log` satisfies it structurally, so `payments/backend.ts` passes the
 * module's own logger and a test passes a recorder. Declared here rather than
 * imported so the handler carries no opinion about who is logging — the same
 * shape `GatewayRefundRegistry` takes for its collision warning.
 */
export interface SettlementLogger {
  warn(details: object, message: string): void;
}

/**
 * What asked for a transition, so a refused one names its own origin in the
 * log. The first two are the payment method's operator-configurable settings;
 * the third is this module's own rule that a fully refunded order is held for
 * review, which no setting governs.
 */
type TransitionTrigger = 'status_on_success' | 'status_on_failure' | 'full_refund';

/** On `providerDetails`: a decline reported after the payment was given back, in part or whole (issue #3807). */
const DECLINED_AFTER_REFUND_KEY = 'declinedAfterRefund';

/** Issue #3807 — what had ended the order before the payment arrived, so that its money is to go back. */
function receivedAfter(order: OrderPaymentStatusApplied): 'refund' | 'cancellation' | null {
  if (order.outcome === 'refused' && order.paymentStatus === 'refunded') return 'refund';
  return order.status === ORDER_STATUS_CANCELLED ? 'cancellation' : null;
}

/**
 * ReceivePaymentHandler (feature 034, FR-022/FR-023/FR-025).
 *
 * Resolves a Payment from the ingress payload, applies the outcome, and asks
 * the order lifecycle for the move the method's `statusOnSuccess` /
 * `statusOnFailure` names. Idempotent: a success after a terminal `paid` is a
 * no-op; a failure after `paid` is rejected (no downgrade). Resolves a late
 * event even when the adapter has since been de-registered (it keys on the
 * persisted Payment, not the live registry).
 *
 * **The lifecycle answers; this handler does not decide** (feature 085 Phase
 * D). It used to assign `order.status` after asking an `OrderStatusRegistry`
 * whether the code existed, which is a different question from whether the
 * order may go there — so the ingress wrote transitions the configured graph
 * forbids, on the happy path, while an operator making the same move by hand
 * was refused. Existence is now the port's `unknown_status` answer and
 * reachability its `not_permitted` one, and both leave the order where it is.
 */
export class ReceivePaymentHandler {
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * The method behind the payment, as `payment_methods` publishes it. Read
     * inside the settlement transaction, as `shipments` reads its delivery
     * method: it is a read of a row this transaction never writes, so it is not
     * held by `payments_order_fk` and carries none of the atomicity the `Order`
     * import above does. When `payment_methods` is off it throws, inside the
     * transaction, and the payment and the order roll back together.
     */
    private readonly paymentMethodRead: PaymentMethodReadPort,
    /**
     * The lifecycle write (feature 085 Phase D). It validates against the
     * configured graph, runs the veto guards, records the audit entry and
     * applies the status's side-effects — the five things the assignment this
     * replaced did none of, which is why a payment-driven cancellation used to
     * leave the order's stock allocated forever and audited nowhere.
     *
     * **Called after this handler's transaction has committed**, never inside
     * it: the port takes its own `EntityManager`, so a call from inside would
     * write the order on a different pooled connection whose commit the
     * enclosing rollback cannot reach (issue #200). The port's own doc block
     * states the obligation.
     *
     * It announces the change too — `OrderTransitionService` emits the
     * templated `order.status.*.after` events itself — so this handler no
     * longer resolves `orderStatusAnnouncePort`. Doing both would emit every
     * payment-driven status change twice.
     *
     * `orderCommandPort` since 0.113.0 (`specs/186-aggregate-ports/` US4):
     * the Order aggregate's port, called with `source: 'payment'`, which the
     * audit entry records beside the system actor.
     */
    private readonly orderCommands: Pick<OrderCommandPort, 'applyStatus'>,
    /**
     * The money axis of the order this payment settles (feature 080, T048).
     *
     * **Called inside this handler's transaction**, unlike `orderCommands`
     * above, and the asymmetry is the whole reason there are two ports rather
     * than one: `payments_order_fk` (`on delete restrict`) holds the payment row
     * and `orders.payment_status` together, so that write may not commit
     * separately from this one — while a *lifecycle* transition obtains its own
     * `EntityManager` and may not run inside it. The interface takes the
     * caller's `EntityManager` as a required parameter for exactly that reason
     * (D-169), and the header above states the constraint in full.
     */
    private readonly orderPaymentStatus: OrderPaymentStatusApplyPort,
    /**
     * The post-commit drain for a payment-status settlement (issue #1576).
     * `orders` records any obligation inside `applyPaymentStatus` on this
     * handler's transaction; this port attempts the release after it commits.
     * `orders` owns both the transition-effect ledger and `CreditLimitPort`
     * access, so `payments` must never reach them directly.
     *
     * **Called after the commit for `drainForOrder`**, never inside the
     * settlement transaction (issue #200).
     */
    private readonly orderPaymentSettlementEffects: OrderPaymentSettlementEffectsPort,
    /** Where a refused transition is recorded; see {@link SettlementLogger}. */
    private readonly log: SettlementLogger,
    private readonly events?: PaymentEventBus,
    /** Issue #3757 — what is left to pay once a return lowered it. Read before the settlement transaction. */
    private readonly orderAmountDue?: Pick<OrderAmountDueReadPort, 'findByOrderId'>,
    /** Issue #3807 — told, on the settlement's transaction, of a payment of an order already paid. */
    private readonly secondPaymentBell?: SecondPaymentBell,
    /** Issue #3807 — makes two reports about one order wait for each other. */
    private readonly orderLock?: OrderPaymentStatusLockPort,
    /** Issue #4036 — tells the staff of a refund that somebody has to check. */
    private readonly refundAnomalies?: RefundAnomalyAnnouncer,
  ) {}

  async receive(input: ReceivePayment): Promise<ReceivePaymentResult> {
    // command-coverage-ignore: provider payment-event ingestion — stamps the
    // attempt result on the Payment row and the order's payment status, then
    // asks `orderCommandPort` for the lifecycle move, which records the
    // `order.status_transition` audit entry co-transactionally with the status
    // write it performs. The reason on this marker used to claim that audit
    // while the handler assigned `order.status` itself and reached the orders
    // flow at no point (feature 085, R3); Phase D made the claim true by
    // routing the move through the seam that carries it. A success whose
    // amount or currency differs from what was owed moves no status at all: it
    // only records the difference on the attempt's own `providerDetails`, as
    // `reflectRefund` records a refund it could not apply.
    const due = await this.#amountDue(input);
    const orderNumber = await this.#orderNumber(input);
    const em = this.emFactory();
    const result = await em.transactional(async (tx) => {
      const found = await this.resolvePayment(tx, input);
      if (!found) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Payment not found for the given reference.');
      }
      // Issue #3807 — read again under the order's lock and its own: the buyer's return page and the
      // webhook report one success at the same moment, and an operator may close the attempt then. The
      // second of them must see what the first wrote.
      await this.orderLock?.lockPaymentRecorded(tx, found.orderId);
      const payment = (await tx.findOne(Payment, { id: found.id }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true })) ?? found;

      // Idempotency / terminal-state guards (FR-025). A payment given back since was paid as well.
      if (payment.status === 'paid' || payment.status === 'partially_refunded' || payment.status === 'refunded') {
        if (input.outcome === 'failure') {
          // Money went back since, so the payment was taken: a late decline is kept beside it and
          // acknowledged, or the gateway reports it again for days (issue #3807).
          if (payment.status !== 'paid') {
            payment.providerDetails = {
              ...(payment.providerDetails ?? {}),
              [DECLINED_AFTER_REFUND_KEY]: { failureReason: input.failureReason ?? null, ...(input.providerDetails ? { details: input.providerDetails } : {}) },
            };
            const { added: anomalies } = keepRefundReports(payment, input.providerDetails);
            await tx.flush();
            return {
              payment,
              anomalies,
              orderStatus: null as string | null,
              idempotent: true,
              emit: false,
              transition: null as { to: string; setting: TransitionTrigger } | null,
              refused: null as { from: string; to: string } | null,
              owesEffects: false,
              mismatch: null as ReceivePaymentSettlementMismatch | null,
            };
          }
          // A failure of a paid one is refused below, once what came with it is kept (issue #4036).
        }
        const { added: anomalies, changed } = keepRefundReports(payment, input.providerDetails);
        if (changed) await tx.flush();
        return {
          payment,
          anomalies,
          orderStatus: null as string | null,
          idempotent: true,
          emit: false,
          transition: null as { to: string; setting: TransitionTrigger } | null,
          refused: null as { from: string; to: string } | null,
          owesEffects: false,
          mismatch: null as ReceivePaymentSettlementMismatch | null,
        };
      }

      // Issue #3807 — an operator closed the attempt before its decline was reported. The order may
      // wait for a newer attempt by now, so the decline is kept on the attempt and moves nothing else.
      if (input.outcome === 'failure' && payment.status === 'failed' && payment.closedAt) {
        payment.failureReason = input.failureReason ?? payment.failureReason ?? null;
        const anomalies = input.providerDetails ? settledDetails(payment, input.providerDetails) : [];
        await tx.flush();
        return {
          payment,
          anomalies,
          orderStatus: null as string | null,
          idempotent: true,
          emit: false,
          transition: null as { to: string; setting: TransitionTrigger } | null,
          refused: null as { from: string; to: string } | null,
          owesEffects: false,
          mismatch: null as ReceivePaymentSettlementMismatch | null,
        };
      }

      // A success is applied only when what the provider reports settling is
      // what the attempt was owed. A differing one changes nothing about the
      // payment's status or the order: it is kept on the attempt, beside the
      // provider's own details, for an operator to follow up, and the call
      // answers normally so the gateway acknowledges the provider — a throw
      // would be redelivered and differ again on every delivery. A repeat of
      // the same notification finds it already recorded and writes nothing.
      // A success that reports no amount or no currency is still applied, but
      // that is deprecated since 0.115.0: both become required on a success in
      // a later minor release (contract-surface.md § Deprecation). The warning
      // is how a gateway module learns it a release ahead.
      if (input.outcome === 'success') {
        const missing = [
          ...(input.amount === undefined ? ['amount'] : []),
          ...(input.currency === undefined ? ['currency'] : []),
        ];
        if (missing.length > 0) {
          this.log.warn(
            { paymentId: payment.id, orderId: payment.orderId, missing },
            'payments: a successful settlement reported no ' + missing.join(' or ') + '; it was applied ' +
              'unchecked, and both will be required in a later minor release',
          );
        }
      }
      const difference = input.outcome === 'success' ? settlementDifference(payment, input, due) : null;
      if (difference) {
        const recorded = settlementMismatchesOf(payment.providerDetails);
        const repeated = recorded.find((entry) => sameDifference(entry, difference));
        const repeat = repeated !== undefined;
        const mismatch: ReceivePaymentSettlementMismatch = repeated ?? { ...difference, recordedAt: new Date().toISOString() };
        if (!repeat) {
          payment.providerDetails = {
            ...(payment.providerDetails ?? {}),
            [SETTLEMENT_MISMATCH_KEY]: mismatch,
            [SETTLEMENT_MISMATCHES_KEY]: [...recorded, mismatch].slice(-SETTLEMENT_MISMATCHES_KEPT),
          };
        }
        const { added: anomalies, changed } = keepRefundReports(payment, input.providerDetails);
        if (!repeat || changed) await tx.flush();
        return {
          payment,
          anomalies,
          orderStatus: null as string | null,
          idempotent: repeat,
          emit: false,
          transition: null as { to: string; setting: TransitionTrigger } | null,
          refused: null as { from: string; to: string } | null,
          owesEffects: false,
          mismatch: mismatch as ReceivePaymentSettlementMismatch | null,
        };
      }

      const method = await this.paymentMethodRead.findById(payment.paymentMethodId);
      let transition: { to: string; setting: TransitionTrigger } | null = null;
      // The order this settlement moves, written through its owner's
      // `EntityManager`-taking port on THIS transaction (see the header). It
      // answers `null` for an order that is not there — the same state the
      // `if (order)` guards this replaces described — and a published record
      // otherwise, so the lifecycle status below is read rather than reachable.
      let applied: Awaited<ReturnType<OrderPaymentStatusApplyPort['applyPaymentStatus']>> = null;
      let anomalies: readonly RefundAnomaly[] = [];

      if (input.outcome === 'success') {
        payment.status = 'paid';
        payment.paidAt = new Date();
        // Issue #3757 — the attempt took what was due, so that is what was received and can be refunded.
        if (due !== null && input.amount !== undefined && compareDecimals(decimalText(input.amount), due) === 0) {
          payment.amount = due;
        }
        if (input.externalReference !== undefined) {
          payment.externalReference = input.externalReference ?? null;
        }
        if (input.providerDetails) anomalies = settledDetails(payment, input.providerDetails);
        applied = await this.orderPaymentStatus.applyPaymentStatus(tx, {
          orderId: payment.orderId,
          paymentStatus: 'paid',
        });
        const why = applied ? await this.#unexpected(tx, payment, applied) : null;
        const after = applied ? receivedAfter(applied) : null;
        if (after) payment.providerDetails = { ...(payment.providerDetails ?? {}), [RECEIVED_AFTER_KEY]: after };
        if (why) this.secondPaymentBell?.ring(tx, payment, why, orderNumber);
        if (method?.statusOnSuccess) {
          transition = { to: method.statusOnSuccess, setting: 'status_on_success' };
        }
      } else {
        payment.status = 'failed';
        payment.failureReason = input.failureReason ?? null;
        if (input.providerDetails) anomalies = settledDetails(payment, input.providerDetails);
        // Feature 085 (FR-001) — the decline is recorded on the money axis
        // too. The lifecycle status alone could not say it: the method's
        // `status_on_failure` is operator-configurable, so two orders sitting
        // at the same status may have arrived there for opposite reasons, and
        // the buyer's retry and the operator's list both need to know which.
        applied = await this.orderPaymentStatus.applyPaymentStatus(tx, {
          orderId: payment.orderId,
          paymentStatus: 'failed',
        });
        if (method?.statusOnFailure) {
          transition = { to: method.statusOnFailure, setting: 'status_on_failure' };
        }
      }

      // Issue #1574 — the order's money axis refused the move (a late decline
      // on an order already paid, a late success on a refunded one). The
      // payment row keeps the provider's fact, and the method's
      // `status_on_success` / `status_on_failure` — the consequence of the
      // money moving — is not asked for: it must not hold a paid order or
      // advance a refunded one.
      const refused: { from: string; to: string } | null =
        applied?.outcome === 'refused'
          ? { from: applied.paymentStatus, to: input.outcome === 'success' ? 'paid' : 'failed' }
          : null;
      if (refused) transition = null;

      await tx.flush();
      return {
        payment,
        orderStatus: applied?.status ?? null,
        idempotent: false,
        emit: true,
        adapter: method?.adapter ?? payment.paymentMethodId,
        transition,
        refused,
        owesEffects: applied?.owesEffects ?? false,
        mismatch: null as ReceivePaymentSettlementMismatch | null,
        anomalies,
      };
    });

    await this.refundAnomalies?.announce(result.payment, result.anomalies);

    if (input.outcome === 'failure' && result.payment.status === 'paid') {
      // The retry's code for the same state, from the other caller (issue #630).
      throw new HttpError(
        409,
        paymentsErrorCodes.PAYMENT_ALREADY_PAID,
        'Payment is already settled; it cannot be marked failed.',
        { code: 'mark_failed', orderId: result.payment.orderId, paymentId: result.payment.id, status: result.payment.status },
      );
    }

    if (result.mismatch) {
      if (!result.idempotent) {
        this.log.warn(
          {
            paymentId: result.payment.id,
            orderId: result.payment.orderId,
            expectedAmount: result.mismatch.expectedAmount,
            expectedCurrency: result.mismatch.expectedCurrency,
            notifiedAmount: result.mismatch.notifiedAmount,
            notifiedCurrency: result.mismatch.notifiedCurrency,
            externalReference: result.mismatch.externalReference,
          },
          'payments: a settlement was reported with an amount or currency that differs from what the payment ' +
            'was owed; it was not applied, the payment stays pending, and the difference is recorded for ' +
            'follow-up (providerDetails.settlementMismatch)',
        );
      }
      return {
        paymentId: result.payment.id,
        status: result.payment.status,
        orderStatus: null,
        idempotent: result.idempotent,
        settlementMismatch: result.mismatch,
      };
    }

    if (result.refused) {
      this.log.warn(
        {
          paymentId: result.payment.id,
          orderId: result.payment.orderId,
          from: result.refused.from,
          to: result.refused.to,
        },
        'payments: the order payment status was not changed, because its current status does not allow the move; ' +
          'the payment is recorded and no order status change was requested',
      );
    }

    /**
     * After the commit, never inside the transaction above (feature 085 R4).
     *
     * `OrderTransitionService` obtains its own `EntityManager`, so a call from
     * inside `em.transactional` would write the order on a second pooled
     * connection that commits on its own — the shape `check:transaction-context`
     * refuses. The asymmetry of putting it here is deliberate and lands on the
     * safe side: a crash between the commit and this line leaves the payment
     * recorded and the lifecycle unmoved, which the buyer retries, where the
     * opposite ordering would hold an order against a payment nobody recorded.
     */
    const orderStatus = result.transition
      ? await this.moveOrder(
          result.payment.orderId,
          result.transition.to,
          result.transition.setting,
          result.orderStatus,
          input.outcome === 'failure' ? (input.failureReason ?? null) : null,
        )
      : result.orderStatus;

    if (result.emit && this.events) {
      const base = { eventId: randomUUID(), occurredAt: new Date().toISOString() };
      if (result.payment.status === 'paid') {
        this.events.emit('payment.received.v1', {
          ...base,
          orderId: result.payment.orderId,
          paymentId: result.payment.id,
          adapter: (result as { adapter?: string }).adapter ?? '',
          externalReference: result.payment.externalReference ?? null,
          attemptNo: result.payment.attemptNo,
        });
      } else {
        this.events.emit('payment.failed.v1', {
          ...base,
          orderId: result.payment.orderId,
          paymentId: result.payment.id,
          adapter: (result as { adapter?: string }).adapter ?? '',
          failureReason: result.payment.failureReason ?? null,
          attemptNo: result.payment.attemptNo,
        });
      }

      // The templated `order.status.*.after` events (feature 038, T026) are no
      // longer emitted from here: `OrderTransitionService` emits them itself,
      // for the transition it applied, with the same actor and the order's
      // business id besides. Announcing again would double every subscriber's
      // reaction to a payment-driven status change.
    }

    // Issue #1576 — move the order and emit the payment event before attempting
    // the durable credit-release obligation: an already-paid replay skips those
    // steps, while the sweep can recover the release. The drain uses its own
    // `EntityManager` after commit (issue #200). Ordinary failures stay queued;
    // a module switched off still propagates after the payment follow-ups.
    if (result.owesEffects) {
      try {
        await this.orderPaymentSettlementEffects.drainForOrder(result.payment.orderId);
      } catch (error) {
        rethrowIfModuleDisabled(error);
        this.log.warn(
          { orderId: result.payment.orderId, error },
          'payments: the immediate attempt at a payment-status follow-up failed; the sweep retries it',
        );
      }
    }

    return {
      paymentId: result.payment.id,
      status: result.payment.status,
      orderStatus,
      idempotent: result.idempotent,
    };
  }

  /**
   * Ask the lifecycle for the move the configured setting names, and answer
   * where the order ended up.
   *
   * Every refusal is a 200 for the provider (contract §"What the caller does
   * with each outcome"): a PSP retries a non-2xx callback indefinitely, and an
   * order an operator has already advanced past payment must not be dragged
   * backwards because a delayed webhook arrived. So the refusal is recorded
   * here and the settlement stands.
   *
   * There is deliberately no `catch`. A `ModuleDisabledError` out of the port's
   * gate is not a refusal — it is the owner being absent — and swallowing it
   * would turn fail-closed into fail-open.
   */
  private async moveOrder(
    orderId: string,
    to: string,
    setting: TransitionTrigger,
    statusBefore: string | null,
    reason: string | null,
  ): Promise<string | null> {
    const outcome: OrderTransitionOutcome = await this.orderCommands.applyStatus(
      orderId,
      { to, reason },
      { source: 'payment' },
    );

    if (outcome.applied) return outcome.to;
    // A second declined attempt on an order already at the failure status: the
    // attempt is recorded, nothing moved, and nothing needs saying (FR-006).
    if (outcome.reason === 'already_there') return outcome.from;

    this.log.warn(
      {
        orderId,
        from: outcome.from,
        to,
        setting,
        refusal: outcome.reason,
        detail: outcome.detail,
      },
      'payments: the requested order status was not applied; the order keeps the one it has',
    );
    return outcome.from ?? statusBefore;
  }

  /**
   * Issue #3575 — announce the payment of an order placed with nothing to pay, whose row
   * placement opened as paid. Any other order is left alone: its payment announces itself.
   */
  async announceSettledAtPlacement(orderId: string): Promise<void> {
    const payment = await this.emFactory().findOne(Payment, { orderId, status: 'paid', amount: '0.00' });
    if (!payment) return;
    const method = await this.paymentMethodRead.findById(payment.paymentMethodId);
    this.events?.emit('payment.received.v1', {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      orderId,
      paymentId: payment.id,
      adapter: method?.adapter ?? '',
      externalReference: null,
      attemptNo: payment.attemptNo,
    });
  }

  /**
   * Reflect a gateway refund onto the Payment + Order (feature 049). Driven by
   * the `charge.refunded` webhook for BOTH Dashboard- and platform-initiated
   * refunds. `refundedAmount` is the gateway's cumulative total, so this is
   * idempotent by construction (re-applying the same total is a no-op) and never
   * calls the gateway back (no refund loop). A fully-refunded payment is never
   * downgraded to partial.
   */
  async reflectRefund(input: {
    // command-coverage-ignore: reflects a provider refund on the payment attempt;
    // the refund/return domain event is audited in the returns/orders flow.
    paymentId?: string;
    orderId?: string;
    /** PaymentIntent id (`pi_…`) — resolves the payment when no paymentId. */
    externalReference?: string;
    /** Cumulative refunded amount in major units. */
    refundedAmount: number;
    currency: string;
    fullyRefunded: boolean;
    externalRefundId?: string | null;
    providerDetails?: Record<string, unknown>;
  }): Promise<{ paymentId: string; changed: boolean } | null> {
    const em = this.emFactory();
    const result = await em.transactional(async (tx) => {
      const found = await this.resolvePaymentForRefund(tx, input);
      if (!found) return null;
      // The order first and then the payment, as `receive` takes them, so a refund and a settlement
      // reported at once wait for each other and never both ways. The payment is held to the commit:
      // the check of a refund report (issue #4036) writes the same details.
      if (input.fullyRefunded) await this.orderLock?.lockPaymentRecorded(tx, found.orderId);
      const payment = (await tx.findOne(Payment, { id: found.id }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true })) ?? found;

      // An amount with more than two decimal places is refused, never rounded
      // (issue #428; nothing is rounded silently). Nothing about the payment's
      // money or status moves and the order is not asked; the payment carries
      // the refusal for an operator to settle by hand, and the call answers
      // normally — a throw would answer the gateway's webhook with an error,
      // which the gateway redelivers, and every delivery would be refused again.
      if (!hasAtMostTwoDecimals(input.refundedAmount)) {
        const reported = decimalText(input.refundedAmount);
        const written = reportRefundAnomaly(payment.providerDetails, {
          reason: 'amount_precision_exceeded',
          reportedRefundedAmount: reported,
          currency: input.currency,
          fullyRefunded: input.fullyRefunded,
          externalRefundId: input.externalRefundId ?? null,
        });
        payment.providerDetails = { ...(payment.providerDetails ?? {}), ...written.details };
        await tx.flush();
        return { payment, changed: false, holdsTheOrder: false, refused: reported as string | null, anomalies: written.added };
      }

      // Exact on its decimal digits (issue #417); `toFixed(2)` rounded the double.
      const newRefunded = roundHalfUp(input.refundedAmount);
      const nextStatus: Payment['status'] = input.fullyRefunded
        ? 'refunded'
        : input.refundedAmount > 0 && payment.status !== 'refunded'
          ? 'partially_refunded'
          : payment.status;
      const changed = payment.refundedAmount !== newRefunded || payment.status !== nextStatus;

      payment.refundedAmount = newRefunded;
      payment.status = nextStatus;
      const reportedByGateway = withRefundAnomalies(payment.providerDetails, input.providerDetails ?? {});
      payment.providerDetails = {
        ...(payment.providerDetails ?? {}),
        ...reportedByGateway.details,
        // Stamp the refund time only when the total actually moved, so a
        // re-delivered webhook does not bump the recorded refund timestamp.
        ...(changed ? { refundedAt: new Date().toISOString() } : {}),
        ...(input.externalRefundId ? { refundReference: input.externalRefundId } : {}),
      };

      // Issue #4036 — booked as the gateway reports it, because that money left; but no attempt can
      // give back more than it took, so somebody has to compare it with the provider.
      const tooMuch =
        compareDecimals(newRefunded, payment.amount) > 0
          ? reportRefundAnomaly(payment.providerDetails, {
              reason: 'refunded_more_than_paid',
              reportedRefundedAmount: newRefunded,
              currency: input.currency,
              fullyRefunded: input.fullyRefunded,
              externalRefundId: input.externalRefundId ?? null,
            })
          : null;
      if (tooMuch) payment.providerDetails = { ...payment.providerDetails, ...tooMuch.details };

      // Only a full refund flips the order's payment status; a partial refund is
      // tracked on the payment while the order stays 'paid'. The port is
      // therefore asked only on a full refund — which is also the only branch
      // that ever needed the order: `Boolean(order) && input.fullyRefunded` was
      // false for every partial one whether the order existed or not, so the
      // read this replaces was doing no work on that path.
      //
      // Issue #3807 — what the order's other payments still hold decides. All of what the order owes, and it
      // is paid as before; a part of it, and it is what a partial refund leaves: the order keeps `paid`
      // and is not held. Only with nothing held is it refunded. Read under the order's lock, taken above, so of two
      // refunds reported at once the second sees the first.
      const stillPaid = input.fullyRefunded && (await this.#anotherHoldsMoney(tx, payment));
      const refunded = input.fullyRefunded && !stillPaid
        ? await this.orderPaymentStatus.applyPaymentStatus(tx, {
            orderId: payment.orderId,
            paymentStatus: 'refunded',
          })
        : null;
      // Issue #1574 — a full refund reported for an order that is not `paid`
      // is refused on the money axis and the column stays. The order is still
      // held: the hold is the operator-review flag, and this is exactly the
      // anomaly it is for.
      const holdsTheOrder = refunded !== null;
      if (refunded?.outcome === 'refused') {
        this.log.warn(
          { paymentId: payment.id, orderId: payment.orderId, from: refunded.paymentStatus, to: 'refunded' },
          'payments: a full refund was reported for an order that is not paid; its payment status was not ' +
            'changed and the order is held for review',
        );
      }

      await tx.flush();
      return {
        payment,
        changed,
        holdsTheOrder,
        refused: null as string | null,
        anomalies: [...reportedByGateway.added, ...(tooMuch?.added ?? [])],
      };
    });

    if (!result) return null;

    await this.refundAnomalies?.announce(result.payment, result.anomalies);

    if (result.refused !== null) {
      this.log.warn(
        {
          paymentId: result.payment.id,
          orderId: result.payment.orderId,
          externalReference: result.payment.externalReference ?? null,
          reportedRefundedAmount: result.refused,
          recordedRefundedAmount: result.payment.refundedAmount,
          currency: input.currency,
          fullyRefunded: input.fullyRefunded,
          externalRefundId: input.externalRefundId ?? null,
        },
        'payments: the gateway reported a refund amount with more than two decimal places; it was not ' +
          'recorded, and the payment is marked for manual attention (providerDetails.refundAnomaly)',
      );
      return { paymentId: result.payment.id, changed: false };
    }

    /**
     * The hold goes through the lifecycle too, after the commit, for the same
     * reason `receive()` does (feature 085 Phase D). This was the third of the
     * three sites that assigned `order.status` directly, and it is the one an
     * operator is most likely to meet: a fully refunded order held for review
     * whose stock nothing had released.
     *
     * Asked on every full refund rather than only on a *changed* one, as the
     * assignment it replaces was: a re-delivered webhook finds the order
     * already on hold and the port answers `already_there`, which writes no
     * second audit entry and emits no second event.
     */
    if (result.holdsTheOrder) {
      await this.moveOrder(
        result.payment.orderId,
        ORDER_STATUS_ON_HOLD,
        'status_on_failure',
        null,
        'Fully refunded; held for operator review.',
      );
    }

    if (result.changed && this.events) {
      this.events.emit('payment.refunded.v1', {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        orderId: result.payment.orderId,
        paymentId: result.payment.id,
        refundedAmount: Number(result.payment.refundedAmount),
        currency: input.currency,
        fullyRefunded: input.fullyRefunded,
        externalRefundId: input.externalRefundId ?? null,
      });
    }
    return { paymentId: result.payment.id, changed: result.changed };
  }

  private async resolvePaymentForRefund(
    tx: EntityManager,
    input: { paymentId?: string; orderId?: string; externalReference?: string },
  ): Promise<Payment | null> {
    if (input.paymentId) return tx.findOne(Payment, { id: input.paymentId });
    if (input.externalReference) {
      const byRef = await tx.findOne(Payment, { externalReference: input.externalReference });
      if (byRef) return byRef;
    }
    if (input.orderId) {
      // The settled payment for the order (most recent attempt).
      return tx.findOne(
        Payment,
        { orderId: input.orderId, status: { $in: ['paid', 'partially_refunded', 'refunded'] } },
        { orderBy: { attemptNo: 'desc' } },
      );
    }
    return null;
  }

  /**
   * Issue #3757 — what is left to pay for the order of a reported success, when its returns lowered it
   * and the reported amount is not the attempt's own; `null` otherwise. Asked outside the settlement
   * transaction, because the answer is read on other connections.
   */
  async #amountDue(input: ReceivePayment): Promise<string | null> {
    if (input.outcome !== 'success' || input.amount === undefined) return null;
    const payment = await this.resolvePayment(this.emFactory(), input);
    if (!payment || payment.status === 'paid' || compareDecimals(decimalText(input.amount), payment.amount) === 0) return null;
    const amountDue = await this.orderAmountDue?.findByOrderId(payment.orderId);
    return amountDue && amountDue.due > 0 ? roundHalfUp(amountDue.due) : null;
  }

  /** What the bell names the order by, read before the settlement's transaction. */
  async #orderNumber(input: ReceivePayment): Promise<string | null> {
    if (input.outcome !== 'success' || !this.secondPaymentBell) return null;
    const payment = await this.resolvePayment(this.emFactory(), input);
    return payment && payment.status !== 'paid' ? this.secondPaymentBell.orderNumber(payment.orderId) : null;
  }

  /** Issue #3807 — why the payment just recorded needs a person; `null` for the one the order waited for. */
  async #unexpected(tx: EntityManager, payment: Payment, order: OrderPaymentStatusApplied): Promise<UnexpectedPayment | null> {
    if (await this.#anotherHoldsMoney(tx, payment)) return 'second';
    const after = receivedAfter(order);
    if (after) return after;
    return order.outcome === 'applied' ? null : 'marked_paid';
  }

  /** Whether money of another payment of the order has not gone back. Asked under the order's lock. */
  async #anotherHoldsMoney(tx: EntityManager, payment: Payment): Promise<boolean> {
    const others = await tx.find(
      Payment,
      { orderId: payment.orderId, id: { $ne: payment.id }, status: { $in: ['paid', 'partially_refunded'] } },
      { refresh: true },
    );
    return others.some((other) => compareDecimals(other.amount, other.refundedAmount) > 0);
  }

  private async resolvePayment(
    tx: EntityManager,
    input: ReceivePayment,
  ): Promise<Payment | null> {
    if (input.paymentId) {
      return tx.findOne(Payment, { id: input.paymentId });
    }
    if (input.orderId && input.externalReference) {
      const byRef = await tx.findOne(Payment, {
        orderId: input.orderId,
        externalReference: input.externalReference,
      });
      if (byRef) return byRef;
      // Fall back to the most recent open attempt for the order.
      return tx.findOne(Payment, { orderId: input.orderId }, { orderBy: { attemptNo: 'desc' } });
    }
    return null;
  }
}
