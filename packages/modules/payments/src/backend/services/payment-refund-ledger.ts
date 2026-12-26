import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { PaymentRefundInput, PaymentRefundResult } from '@endora-commerce/contracts';
import { roundHalfUp } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { paymentsErrorCodes } from '../../manifest.js';
import { confirmedNotMade, decideRefundClaim, type RefundRecordState } from '../domain/refund-claim.js';
import { Payment } from '../entities/payment.entity.js';
import { PaymentRefundRecord } from '../entities/payment-refund-record.entity.js';

/** What the provider does with a gateway refund, as the ledger decided it. */
export type RefundLedgerClaim =
  /** A refund already made for this key: return this, call no gateway. */
  | { kind: 'replay'; result: PaymentRefundResult }
  /** Call the gateway, then {@link RefundLedger.record} its answer on this record. */
  | {
      kind: 'dispatch';
      recordId: string;
      /**
       * Whether an earlier request under this key may have moved money: nothing
       * the gateway answers now says that it did not (issue #2903).
       */
      mayHaveMoved: boolean;
    };

/**
 * The per-key refund ledger `PaymentRefundProvider` consults around a gateway
 * refund (issue #1630). An interface so the provider's dispatch can be tested
 * without a database; {@link PaymentRefundLedger} is the one implementation.
 */
export interface RefundLedger {
  /**
   * Decide the refund before the gateway is called. Throws `422
   * PAYMENT_REFUND_EXCEEDS_REMAINING` above what the payment can still refund,
   * and `422 PAYMENT_REFUND_AMOUNT_CHANGED` for a key already used for another
   * amount; in both cases nothing is written.
   */
  claim(input: PaymentRefundInput): Promise<RefundLedgerClaim>;
  /** Store the gateway's answer to `input` on the record {@link claim} wrote. */
  record(recordId: string, input: PaymentRefundInput, result: PaymentRefundResult): Promise<void>;
  /** The operator states that the unconfirmed refund under a key was not made; `false` when there is none. */
  stateNotMade(idempotencyKey: string): Promise<boolean>;
}

/** The payment statuses a refund is made against: the money was received. */
const PAID_STATUSES: ReadonlyArray<Payment['status']> = ['paid', 'partially_refunded', 'refunded'];

/** What the audit entry of a refund is about: its payment, or the order of one that has none. */
type RefundSubject = { readonly objectType: 'payment' | 'order'; readonly objectId: string };
const subjectOf = (paymentId: string | null, orderId: string): RefundSubject =>
  paymentId ? { objectType: 'payment', objectId: paymentId } : { objectType: 'order', objectId: orderId };

/**
 * What the Commands record (`specs/conventions/audit-state.md`): ids, the
 * key and the record's state. No amount and no gateway text — the payment
 * belongs to an Organization's order, so its money stays off the audit log.
 */
export const PAYMENT_REFUND_AUDIT_KEYS = ['refundRecordId', 'idempotencyKey', 'state'] as const;

/**
 * The database ledger: one `payment_refund_records` row per idempotency key.
 *
 * **Two Commands, and the gateway between them, outside both.** The claim
 * locks the paid payment row (`for update`), so two refunds of one payment are
 * decided one after the other and the second sees the first's `pending` row.
 * It commits before the gateway is called: a row lock held across an HTTP call
 * to a payment provider would hold every other refund of that payment, and the
 * webhook reporting this one, for as long as the provider takes to answer.
 *
 * **An order without a paid payment is claimed and recorded too, uncapped**
 * (issue #2903): there is no money received to cap against, and a retry must
 * still find that the gateway was asked. The record names the order's latest
 * payment, which counts it once that payment turns out paid, or none.
 */
export class PaymentRefundLedger implements RefundLedger {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly commandBus: () => CommandBus,
  ) {}

  async claim(input: PaymentRefundInput): Promise<RefundLedgerClaim> {
    // Which payment the audit entry names. Read without the lock; the
    // Command locks the row by id and reads its status again.
    const em = this.emFactory();
    const latestFirst = { orderBy: { attemptNo: 'desc', createdAt: 'desc' } } as const;
    const payment =
      (await em.findOne(Payment, { orderId: input.orderId, status: { $in: [...PAID_STATUSES] } }, latestFirst)) ??
      (await em.findOne(Payment, { orderId: input.orderId }, latestFirst));
    return this.commandBus().run(this.#claimCommand(payment?.id ?? null, input));
  }

  async record(recordId: string, input: PaymentRefundInput, result: PaymentRefundResult): Promise<void> {
    const row = await this.emFactory().findOneOrFail(PaymentRefundRecord, { id: recordId });
    await this.commandBus().run(this.#recordCommand(subjectOf(row.paymentId ?? null, input.orderId), recordId, result));
  }

  async stateNotMade(idempotencyKey: string): Promise<boolean> {
    const found = await this.emFactory().findOne(PaymentRefundRecord, { idempotencyKey });
    if (!found) return false;
    return this.commandBus().run<boolean>({
      action: 'payment.refund_stated_not_made',
      ...subjectOf(found.paymentId ?? null, found.orderId),
      run: async ({ em }) => {
        const row = await em.findOneOrFail(PaymentRefundRecord, { id: found.id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        const before = row.state;
        if (before !== 'pending' && before !== 'failed') return { result: false, skipAudit: true };
        if (confirmedNotMade({ state: before, result: row.result ?? null })) return { result: true, skipAudit: true };
        row.state = 'failed';
        row.result = { ...(row.result ?? {}), state: 'failed', nothingMoved: true };
        await em.flush();
        return {
          result: true,
          before: { refundRecordId: row.id, idempotencyKey, state: before },
          after: { refundRecordId: row.id, idempotencyKey, state: row.state },
        };
      },
    });
  }

  #claimCommand(paymentId: string | null, input: PaymentRefundInput): Command<RefundLedgerClaim> {
    return {
      action: 'payment.refund_claim',
      ...subjectOf(paymentId, input.orderId),
      run: async ({ em }) => {
        const outcome = await this.#claim(em, paymentId, input);
        // A replay or a resumed claim writes nothing, so it records nothing.
        if (!outcome.written) return { result: outcome.claim, skipAudit: true };
        return {
          result: outcome.claim,
          before: outcome.before,
          after: { refundRecordId: outcome.recordId, idempotencyKey: input.idempotencyKey, state: 'pending' },
        };
      },
    };
  }

  async #claim(
    em: EntityManager,
    paymentId: string | null,
    input: PaymentRefundInput,
  ): Promise<
    | { written: false; claim: RefundLedgerClaim }
    | { written: true; claim: RefundLedgerClaim; recordId: string; before: Record<string, unknown> | null }
  > {
    const payment = paymentId
      ? await em.findOne(Payment, { id: paymentId }, { lockMode: LockMode.PESSIMISTIC_WRITE })
      : null;
    const paid = payment && PAID_STATUSES.includes(payment.status) ? payment : null;

    const record = await em.findOne(PaymentRefundRecord, { idempotencyKey: input.idempotencyKey });
    const others = paid ? await this.#othersAgainst(em, paid, input) : [];
    const requested = roundHalfUp(input.amount);
    const decision = decideRefundClaim({
      requested: input.amount,
      payment: paid ? { amount: paid.amount, refundedAmount: paid.refundedAmount } : null,
      record: record ? { amount: record.amount, state: record.state, result: record.result ?? null } : null,
      others: others.map((r) => ({ amount: r.amount, state: r.state })),
    });

    switch (decision.kind) {
      case 'replay':
        return { written: false, claim: { kind: 'replay', result: decision.result } };
      case 'resume':
        return { written: false, claim: { kind: 'dispatch', recordId: record!.id, mayHaveMoved: true } };
      case 'amount_changed':
        throw new HttpError(
          422,
          paymentsErrorCodes.PAYMENT_REFUND_AMOUNT_CHANGED,
          'A refund of a different amount was already requested with this idempotency key.',
          { requested, recorded: decision.recorded, currency: record!.currency },
        );
      case 'exceeds':
        throw new HttpError(
          422,
          paymentsErrorCodes.PAYMENT_REFUND_EXCEEDS_REMAINING,
          'The refund is more than the payment can still refund.',
          { requested, maximum: decision.maximum, currency: paid!.currency },
        );
      case 'claim': {
        const before = record
          ? { refundRecordId: record.id, idempotencyKey: record.idempotencyKey, state: record.state }
          : null;
        const mayHaveMoved = record != null && !confirmedNotMade({ state: record.state, result: record.result ?? null });
        // A failed record is claimed again in place, so the key stays unique.
        const row =
          record ??
          em.create(PaymentRefundRecord, {
            paymentId: payment?.id ?? null,
            orderId: input.orderId,
            idempotencyKey: input.idempotencyKey,
            amount: requested,
            currency: input.currency,
            state: 'pending',
          });
        row.paymentId = payment?.id ?? null;
        row.amount = requested;
        row.currency = input.currency;
        row.state = 'pending';
        row.result = null;
        em.persist(row);
        await em.flush();
        return { written: true, claim: { kind: 'dispatch', recordId: row.id, mayHaveMoved }, recordId: row.id, before };
      }
    }
  }

  /**
   * The order's refunds under other keys that count against `paid`: its own, and
   * those made while the order had no paid payment. Not those of another paid
   * payment, which are money of that one.
   */
  async #othersAgainst(em: EntityManager, paid: Payment, input: PaymentRefundInput): Promise<PaymentRefundRecord[]> {
    const rows = await em.find(PaymentRefundRecord, { orderId: input.orderId, idempotencyKey: { $ne: input.idempotencyKey } });
    const otherPaid = await em.find(Payment, { orderId: input.orderId, id: { $ne: paid.id }, status: { $in: [...PAID_STATUSES] } });
    const elsewhere = new Set(otherPaid.map((p) => p.id));
    return rows.filter((r) => !r.paymentId || !elsewhere.has(r.paymentId));
  }

  #recordCommand(subject: RefundSubject, recordId: string, result: PaymentRefundResult): Command<void> {
    return {
      action: 'payment.refund_record',
      ...subject,
      run: async ({ em }) => {
        const row = await em.findOneOrFail(PaymentRefundRecord, { id: recordId });
        const before: RefundRecordState = row.state;
        row.state = result.state;
        row.result = result;
        await em.flush();
        return {
          result: undefined,
          before: { refundRecordId: row.id, idempotencyKey: row.idempotencyKey, state: before },
          after: { refundRecordId: row.id, idempotencyKey: row.idempotencyKey, state: row.state },
        };
      },
    };
  }
}
