import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { PaymentRefundInput, PaymentRefundPort, PaymentRefundResult } from '@endora-commerce/contracts';
import { compareDecimals, moneySum, roundHalfUp } from '@endora-commerce/contracts';
import type { Command, CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { paymentsErrorCodes } from '../../manifest.js';
import { confirmedNotMade, decideRefundClaim, isUnconfirmed, reportedElsewhere, type RefundRecordState } from '../domain/refund-claim.js';
import { Payment } from '../entities/payment.entity.js';
import { PaymentRefundRecord } from '../entities/payment-refund-record.entity.js';
import { LATEST_FIRST, PAID_STATUSES, othersAgainst, readOrderRefunds, readRefundStanding, refundStandingOf, reportedWhenStated, statementOf, type RecordedStatement, type RefundStanding } from './refund-evidence.js';

/** What the provider does with a gateway refund, as the ledger decided it. */
export type RefundLedgerClaim =
  /** A refund already made for this key: return this, call no gateway. */
  | { kind: 'replay'; result: PaymentRefundResult }
  /**
   * The provider reported a refund after an operator stated that this one was not
   * made (issue #3342): call no gateway, until somebody states what it is.
   */
  | { kind: 'reported_after_statement' }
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
  /**
   * What is known of `input` without asking a gateway, for one that cannot be
   * asked: the answer of a refund made, `unconfirmed`, or `null` when no money
   * can have moved for its key. Refuses another amount as {@link claim} does.
   */
  known(input: PaymentRefundInput): Promise<PaymentRefundResult | 'unconfirmed' | null>;
  /** The operator states that the unconfirmed refund under a key was not made; `false` when there is none. */
  stateNotMade(idempotencyKey: string, statement?: NotMadeStatement): Promise<boolean>;
  /** The same as a Command, for the caller to run as a child; `null` when no refund is recorded. */
  stateNotMadeCommand(idempotencyKey: string, statement?: NotMadeStatement): Promise<Command<boolean> | null>;
  /** The operator states that it was made, under this reference; `false` when there is none unconfirmed. */
  stateMade(idempotencyKey: string, made: RefundMade): Promise<boolean>;
  /** Clear the stated reasons under these keys (issue #3419); answers how many there were. */
  eraseStatementReasons(idempotencyKeys: readonly string[]): Promise<number>;
  /** The operator paid `input` by hand; `false` when a gateway may have made it. */
  statePaidByHand(input: PaymentRefundInput): Promise<boolean>;
}

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const PAYMENT_ERASE_STATEMENT_REASON_ACTION = 'payment.erase_refund_statement_reason';

/** What the operator read at the provider of a refund it made. */
export type RefundMade = Parameters<PaymentRefundPort['stateMade']>[1];
/** Why the operator says that a refund nothing is paid under any more was not made (issue #3419). */
export type NotMadeStatement = NonNullable<Parameters<PaymentRefundPort['stateNotMade']>[1]>;

/** What the audit entry of a refund is about: its payment, or the order of one that has none. */
type RefundSubject = { readonly objectType: 'payment' | 'order'; readonly objectId: string };
const subjectOf = (paymentId: string | null, orderId: string): RefundSubject =>
  paymentId ? { objectType: 'payment', objectId: paymentId } : { objectType: 'order', objectId: orderId };

/**
 * What the Commands record (`specs/conventions/audit-state.md`): ids, the
 * key and the record's state. No amount and no gateway text — the payment
 * belongs to an Organization's order, so its money stays off the audit log. Nor
 * the reason of a statement: it is free text, kept on the record.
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
    /** The grant of {@link PAYMENT_ERASE_STATEMENT_REASON_ACTION}, which this module received from `ctx.erasureGrant`. */
    private readonly erasure: ErasureGrant,
  ) {}

  async claim(input: PaymentRefundInput): Promise<RefundLedgerClaim> {
    return this.commandBus().run(this.#claimCommand(await this.#paymentIdOf(input.orderId), input));
  }

  /**
   * Which payment the audit entry names. Read without the lock; the Command
   * locks the row by id and reads its status again.
   */
  async #paymentIdOf(orderId: string): Promise<string | null> {
    const em = this.emFactory();
    const payment =
      (await em.findOne(Payment, { orderId, status: { $in: [...PAID_STATUSES] } }, LATEST_FIRST)) ??
      (await em.findOne(Payment, { orderId }, LATEST_FIRST));
    return payment?.id ?? null;
  }

  async record(recordId: string, input: PaymentRefundInput, result: PaymentRefundResult): Promise<void> {
    const row = await this.emFactory().findOneOrFail(PaymentRefundRecord, { id: recordId });
    await this.commandBus().run(this.#recordCommand(subjectOf(row.paymentId ?? null, input.orderId), recordId, result));
  }

  async known(input: PaymentRefundInput): Promise<PaymentRefundResult | 'unconfirmed' | null> {
    const em = this.emFactory();
    const row = await em.findOne(PaymentRefundRecord, { idempotencyKey: input.idempotencyKey });
    if (!row) return null;
    if ((await readRefundStanding(em, row)).state === 'pending') return 'unconfirmed';
    if (confirmedNotMade({ state: row.state, result: row.result ?? null })) return null;
    const claim = await this.claim(input);
    return claim.kind === 'replay' ? claim.result : 'unconfirmed';
  }

  async stateNotMade(idempotencyKey: string, statement?: NotMadeStatement): Promise<boolean> {
    return this.#run(await this.#notMadeCommand(idempotencyKey, statement, false));
  }

  stateNotMadeCommand(idempotencyKey: string, statement?: NotMadeStatement): Promise<Command<boolean> | null> {
    return this.#notMadeCommand(idempotencyKey, statement, true);
  }

  /** `known`: whether one already known not to have been made takes the statement too. */
  #notMadeCommand(idempotencyKey: string, statement: NotMadeStatement | undefined, known: boolean): Promise<Command<boolean> | null> {
    return this.#stateCommand(idempotencyKey, 'payment.refund_stated_not_made', statement?.reason, known, (row, standing) => {
      if (!standing.reportedAfterStatement && confirmedNotMade({ state: row.state, result: row.result ?? null })) {
        if (!statement) return 'already';
        // Only the statement is new: what was reported when it became known stays the measure of a later report.
        return known ? { ...row.result!, state: 'failed' } : 'refused';
      }
      // The provider reported a refund that may be this one: its word goes first.
      if (standing.state !== 'pending') return 'refused';
      // Compared under the lock: a report that came after the operator looked was never confirmed.
      if (compareDecimals(standing.reported, 0) > 0 && compareDecimals(standing.reported, statement?.despiteReported ?? 0) !== 0) return 'refused';
      return {
        ...(row.result ?? {}),
        state: 'failed',
        nothingMoved: true,
        // What is reported beyond this goes before the statement (issue #3342).
        providerDetails: { ...row.result?.providerDetails, reportedWhenStated: moneySum([reportedWhenStated(row) ?? '0.00', standing.reported]) },
      };
    });
  }

  async stateMade(idempotencyKey: string, made: RefundMade): Promise<boolean> {
    return this.#run(
      await this.#stateCommand(idempotencyKey, 'payment.refund_stated_made', made.reason, false, () => ({
        state: 'issued',
        externalReference: made.externalReference,
        providerDetails: { statedByOperator: true, refundedOn: made.refundedOn },
      })),
    );
  }

  async #run(command: Command<boolean> | null): Promise<boolean> {
    return command ? this.commandBus().run(command) : false;
  }

  /** Not capped: the money is gone, whatever the payment had left. It counts against the next refund. */
  async statePaidByHand(input: PaymentRefundInput): Promise<boolean> {
    const paymentId = await this.#paymentIdOf(input.orderId);
    return this.commandBus().run<boolean>({
      action: 'payment.refund_stated_paid_by_hand',
      ...subjectOf(paymentId, input.orderId),
      run: async ({ em }) => {
        const payment = paymentId ? await em.findOne(Payment, { id: paymentId }, { lockMode: LockMode.PESSIMISTIC_WRITE }) : null;
        const paid = payment && PAID_STATUSES.includes(payment.status) ? payment : null;
        const record = await em.findOne(PaymentRefundRecord, { idempotencyKey: input.idempotencyKey }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        const standing = record ? (await readRefundStanding(em, record)).state : null;
        if (standing === 'issued' || standing === 'pending') return { result: standing === 'issued', skipAudit: true };
        const before = record ? { refundRecordId: record.id, idempotencyKey: record.idempotencyKey, state: record.state } : null;
        const row = record ?? this.#newRecord(em, paymentId, input);
        if (standing !== 'pending_manual') {
          this.#noteReported(row, payment, paid ? othersAgainst(await readOrderRefunds(em, input.orderId), paid, input.idempotencyKey) : []);
          row.paymentId = paymentId;
          row.amount = roundHalfUp(input.amount);
          row.currency = input.currency;
        }
        row.state = 'issued';
        row.result = { state: 'issued', providerDetails: { statedByOperator: true, paidByHand: true } };
        em.persist(row);
        await em.flush();
        return {
          result: true,
          before,
          after: { refundRecordId: row.id, idempotencyKey: row.idempotencyKey, state: row.state },
        };
      },
    });
  }

  #newRecord(em: EntityManager, paymentId: string | null, input: PaymentRefundInput): PaymentRefundRecord {
    return em.create(PaymentRefundRecord, {
      paymentId,
      orderId: input.orderId,
      idempotencyKey: input.idempotencyKey,
      amount: roundHalfUp(input.amount),
      currency: input.currency,
      state: 'pending',
    });
  }

  /** What the provider had reported of the payment before this refund. */
  #noteReported(row: PaymentRefundRecord, payment: Payment | null, others: readonly PaymentRefundRecord[]): void {
    row.reportedElsewhere = reportedElsewhere(
      payment?.refundedAmount ?? '0.00',
      others.map((r) => ({ amount: r.amount, state: r.state, result: r.result ?? null })),
    );
  }

  /** The operator's word about the refund under a key, while the gateway's answer to it is not final. */
  async #stateCommand(
    idempotencyKey: string,
    action: string,
    reason: string | undefined,
    /** Whether a reason may take the place of one stated before: for a settlement started since. */
    again: boolean,
    decide: (row: PaymentRefundRecord, standing: RefundStanding) => PaymentRefundResult | 'already' | 'refused',
  ): Promise<Command<boolean> | null> {
    const found = await this.emFactory().findOne(PaymentRefundRecord, { idempotencyKey });
    if (!found) return null;
    return {
      action,
      ...subjectOf(found.paymentId ?? null, found.orderId),
      run: async ({ em, actor }) => {
        // The lock a claim takes first, so another refund of the payment is capped before or after this, never beside it.
        if (found.paymentId) await em.findOne(Payment, { id: found.paymentId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        const row = await em.findOneOrFail(PaymentRefundRecord, { id: found.id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        const before = row.state;
        if (before !== 'pending' && before !== 'failed') return { result: false, skipAudit: true };
        const standing = await readRefundStanding(em, row);
        // Stated with a reason once: nothing is stated over it, unless the provider said otherwise since.
        if (!again && statementOf(row) && !standing.reportedAfterStatement) return { result: false, skipAudit: true };
        const stated = decide(row, standing);
        if (stated === 'already' || stated === 'refused') return { result: stated === 'already', skipAudit: true };
        row.state = stated.state;
        row.result = reason
          ? {
              ...stated,
              providerDetails: {
                ...stated.providerDetails,
                statement: { by: actor.actorAdminUserId, at: new Date().toISOString(), reason },
              },
            }
          : stated;
        await em.flush();
        return {
          result: true,
          before: { refundRecordId: row.id, idempotencyKey, state: before },
          after: { refundRecordId: row.id, idempotencyKey, state: row.state },
        };
      },
    };
  }

  /** The next page of the keys that still have a stated reason (issue #3915), in the order of the `C` collation. */
  async listStated({ after, limit }: { readonly after: string | null; readonly limit: number }): Promise<readonly string[]> {
    const rows = await this.emFactory().execute<Array<{ key: string }>>(
      `select "idempotency_key" as "key" from "payment_refund_records"
        where "result" -> 'providerDetails' -> 'statement' ->> 'reason' is not null
          and "idempotency_key" collate "C" > ?
        order by "idempotency_key" collate "C" limit ?`,
      [after ?? '', limit],
    );
    return rows.map((row) => row.key);
  }

  async eraseStatementReasons(idempotencyKeys: readonly string[]): Promise<number> {
    if (idempotencyKeys.length === 0) return 0;
    const rows = await this.emFactory().find(PaymentRefundRecord, { idempotencyKey: { $in: [...idempotencyKeys] } });
    let erased = 0;
    for (const found of rows.filter((row) => statementOf(row)?.reason != null)) {
      if (await this.commandBus().run(this.#eraseReasonCommand(found))) erased += 1;
    }
    return erased;
  }

  #eraseReasonCommand(found: PaymentRefundRecord): Command<boolean> {
    return {
      action: PAYMENT_ERASE_STATEMENT_REASON_ACTION,
      ...subjectOf(found.paymentId ?? null, found.orderId),
      erasure: this.erasure,
      run: async ({ em }) => {
        const row = await em.findOneOrFail(PaymentRefundRecord, { id: found.id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        const details = row.result?.providerDetails;
        const statement = details?.['statement'] as RecordedStatement | undefined;
        if (statement?.reason == null) return { result: false, skipAudit: true };
        row.result = { ...row.result!, providerDetails: { ...details, statement: { ...statement, reason: null } } };
        await em.flush();
        return {
          result: true,
          before: null,
          after: { refundRecordId: row.id, idempotencyKey: row.idempotencyKey, state: row.state },
        };
      },
    };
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
          after: {
            refundRecordId: outcome.recordId,
            idempotencyKey: input.idempotencyKey,
            state: outcome.claim.kind === 'replay' ? 'issued' : 'pending',
          },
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
    const refunds = await readOrderRefunds(em, input.orderId);
    const others = paid ? othersAgainst(refunds, paid, input.idempotencyKey) : [];
    const before = record
      ? { refundRecordId: record.id, idempotencyKey: record.idempotencyKey, state: record.state }
      : null;
    // The provider has reported it made since: nobody is asked for it again.
    let reportedMade = false;
    // Stated as not made, and reported since (issue #3342): no gateway is asked.
    let reportedAfterStatement = false;
    if (record && record.state !== 'issued') {
      const standing = refundStandingOf(record, refunds);
      reportedAfterStatement = standing.reportedAfterStatement === true;
      if (standing.state === 'issued') {
        reportedMade = true;
        record.state = 'issued';
        record.result = { state: 'issued', externalReference: standing.reference };
        await em.flush();
      }
    }
    const requested = roundHalfUp(input.amount);
    const views = others.map((r) => ({
      amount: r.amount,
      // The provider's report is of money that went out, and no statement can free it here.
      state: refundStandingOf(r, refunds).reportedAfterStatement ? ('issued' as const) : r.state,
      result: r.result ?? null,
    }));
    const decision = decideRefundClaim({
      requested: input.amount,
      payment: paid ? { amount: paid.amount, refundedAmount: paid.refundedAmount } : null,
      record: record ? { amount: record.amount, state: reportedAfterStatement ? 'pending' : record.state, result: record.result ?? null } : null,
      others: views,
    });

    switch (decision.kind) {
      case 'replay':
        return reportedMade
          ? { written: true, claim: { kind: 'replay', result: decision.result }, recordId: record!.id, before }
          : { written: false, claim: { kind: 'replay', result: decision.result } };
      case 'resume':
        if (reportedAfterStatement) return { written: false, claim: { kind: 'reported_after_statement' } };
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
          {
            requested,
            maximum: decision.maximum,
            currency: paid!.currency,
            // Issue #3419 — the callers' keys of the refunds somebody has to confirm for this one to fit.
            ...(decision.heldByUnconfirmed
              ? { unconfirmedKeys: others.filter((_, i) => isUnconfirmed(views[i]!)).map((r) => r.idempotencyKey) }
              : {}),
          },
        );
      case 'claim': {
        const mayHaveMoved = record != null && !confirmedNotMade({ state: record.state, result: record.result ?? null });
        // A failed record is claimed again in place, so the key stays unique.
        const row = record ?? this.#newRecord(em, payment?.id ?? null, input);
        row.paymentId = payment?.id ?? null;
        row.amount = requested;
        row.currency = input.currency;
        row.state = 'pending';
        row.result = null;
        // Of the first request that may have moved money: what was reported before it.
        if (!mayHaveMoved) this.#noteReported(row, payment, others);
        em.persist(row);
        await em.flush();
        return { written: true, claim: { kind: 'dispatch', recordId: row.id, mayHaveMoved }, recordId: row.id, before };
      }
    }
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
