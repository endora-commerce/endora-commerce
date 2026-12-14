import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { PaymentRefundInput, PaymentRefundResult } from '@endora-commerce/contracts';
import { roundHalfUp } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { paymentsErrorCodes } from '../../manifest.js';
import { decideRefundClaim, type RefundRecordState } from '../domain/refund-claim.js';
import { Payment } from '../entities/payment.entity.js';
import { PaymentRefundRecord } from '../entities/payment-refund-record.entity.js';

/** What the provider does with a gateway refund, as the ledger decided it. */
export type RefundLedgerClaim =
  /** A refund already made for this key: return this, call no gateway. */
  | { kind: 'replay'; result: PaymentRefundResult }
  /** Call the gateway, then {@link RefundLedger.record} its answer on this record. */
  | { kind: 'dispatch'; recordId: string }
  /** The order has no paid payment to cap against: call the gateway, record nothing. */
  | { kind: 'uncapped' };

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
  /** Store the gateway's answer on the record {@link claim} wrote. */
  record(recordId: string, result: PaymentRefundResult): Promise<void>;
}

/** The payment statuses a refund is made against: the money was received. */
const PAID_STATUSES: ReadonlyArray<Payment['status']> = ['paid', 'partially_refunded', 'refunded'];

/**
 * What the two Commands record (`specs/conventions/audit-state.md`): ids, the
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
 */
export class PaymentRefundLedger implements RefundLedger {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly commandBus: () => CommandBus,
  ) {}

  async claim(input: PaymentRefundInput): Promise<RefundLedgerClaim> {
    // Which payment the audit entry names. Read without the lock; the
    // Command locks the row by id and reads its status again.
    const payment = await this.emFactory().findOne(
      Payment,
      { orderId: input.orderId, status: { $in: [...PAID_STATUSES] } },
      { orderBy: { attemptNo: 'desc', createdAt: 'desc' } },
    );
    // No money received through a payment row: nothing to cap against. The
    // refund goes to the gateway as it did before the ledger existed.
    if (!payment) return { kind: 'uncapped' };
    return this.commandBus().run(this.#claimCommand(payment.id, input));
  }

  async record(recordId: string, result: PaymentRefundResult): Promise<void> {
    const row = await this.emFactory().findOneOrFail(PaymentRefundRecord, { id: recordId });
    await this.commandBus().run(this.#recordCommand(row.paymentId, recordId, result));
  }

  #claimCommand(paymentId: string, input: PaymentRefundInput): Command<RefundLedgerClaim> {
    return {
      action: 'payment.refund_claim',
      objectType: 'payment',
      objectId: paymentId,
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
    paymentId: string,
    input: PaymentRefundInput,
  ): Promise<
    | { written: false; claim: RefundLedgerClaim }
    | { written: true; claim: RefundLedgerClaim; recordId: string; before: Record<string, unknown> | null }
  > {
    const payment = await em.findOne(Payment, { id: paymentId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
    if (!payment || !PAID_STATUSES.includes(payment.status)) return { written: false, claim: { kind: 'uncapped' } };

    const record = await em.findOne(PaymentRefundRecord, { idempotencyKey: input.idempotencyKey });
    const others = await em.find(PaymentRefundRecord, {
      paymentId: payment.id,
      idempotencyKey: { $ne: input.idempotencyKey },
    });
    const requested = roundHalfUp(input.amount);
    const decision = decideRefundClaim({
      requested: input.amount,
      payment: { amount: payment.amount, refundedAmount: payment.refundedAmount },
      record: record ? { amount: record.amount, state: record.state, result: record.result ?? null } : null,
      others: others.map((r) => ({ amount: r.amount, state: r.state })),
    });

    switch (decision.kind) {
      case 'replay':
        return { written: false, claim: { kind: 'replay', result: decision.result } };
      case 'resume':
        return { written: false, claim: { kind: 'dispatch', recordId: record!.id } };
      case 'amount_changed':
        throw new HttpError(
          422,
          paymentsErrorCodes.PAYMENT_REFUND_AMOUNT_CHANGED,
          'A refund of a different amount was already requested with this idempotency key.',
          { requested, recorded: decision.recorded, currency: payment.currency },
        );
      case 'exceeds':
        throw new HttpError(
          422,
          paymentsErrorCodes.PAYMENT_REFUND_EXCEEDS_REMAINING,
          'The refund is more than the payment can still refund.',
          { requested, maximum: decision.maximum, currency: payment.currency },
        );
      case 'claim': {
        const before = record
          ? { refundRecordId: record.id, idempotencyKey: record.idempotencyKey, state: record.state }
          : null;
        // A failed record is claimed again in place, so the key stays unique.
        const row =
          record ??
          em.create(PaymentRefundRecord, {
            paymentId: payment.id,
            idempotencyKey: input.idempotencyKey,
            amount: requested,
            currency: input.currency,
            state: 'pending',
          });
        row.paymentId = payment.id;
        row.amount = requested;
        row.currency = input.currency;
        row.state = 'pending';
        row.result = null;
        em.persist(row);
        await em.flush();
        return { written: true, claim: { kind: 'dispatch', recordId: row.id }, recordId: row.id, before };
      }
    }
  }

  #recordCommand(paymentId: string, recordId: string, result: PaymentRefundResult): Command<void> {
    return {
      action: 'payment.refund_record',
      objectType: 'payment',
      objectId: paymentId,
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
