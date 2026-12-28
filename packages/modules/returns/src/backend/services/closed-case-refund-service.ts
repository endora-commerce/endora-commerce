import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, compareDecimals, isUuidShape, roundHalfUp } from '@endora-commerce/contracts';
import type {
  AdminUserReadPort,
  ClosedCaseRefund,
  ClosedCaseRefundStatementRequest,
  PaymentRefundPort,
  PaymentRefundRecordReadPort,
  PaymentRefundRecordView,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { hasUnfinishedSettlement, refundStatementRefused } from '../domain/settlement-decision.js';
import { RETURN_STATUS_RESOLVED } from '../domain/return-status-graph.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import { isoDay } from './correction-input.js';
import { withOrderSettlementLock } from './order-settlement-lock.js';
import type { ReturnSettlementService } from './return-settlement-service.js';
import type { ReturnStatusGraphService } from './return-status-graph-service.js';

export interface ClosedCaseRefundServiceDeps {
  emFactory: () => EntityManager;
  graphService: Pick<ReturnStatusGraphService, 'loadGraph'>;
  /** Whether `payments` is present: while it is not, the page shows nothing of the refund. */
  paymentsPresent: () => boolean;
  refundRecords: PaymentRefundRecordReadPort;
  paymentRefund: Pick<PaymentRefundPort, 'stateMade' | 'stateNotMade'>;
  /** Takes a started settlement back with the statement that its refund was not made (issue #3342). */
  settlement: Pick<ReturnSettlementService, 'takeBackUnfinishedRefund'>;
  /** Absent: whoever made a statement is not named. */
  adminUsers?: Pick<AdminUserReadPort, 'findByIds'>;
  resolveTimeZone: (salesChannelId: string) => Promise<string>;
}

type ClosedCase = ReturnCase & { orderId: string };

/**
 * A refund a gateway was asked for on a case that has ended since, while nothing
 * confirms what became of it (issue #3419). It holds money against its payment
 * until the operator says once what they read at the provider. The statement is
 * kept on the refund's record, in one transaction with what it changes; nothing
 * on the case changes, and no document or e-mail follows.
 *
 * On an open case whose settlement was started and not finished, the statement
 * that no refund was made takes that settlement back (issue #3342). What the
 * provider reports after a statement is shown for good, on either kind of case.
 */
export class ClosedCaseRefundService {
  constructor(private readonly deps: ClosedCaseRefundServiceDeps) {}

  /** What the case page shows, or `null` when there is nothing to say or to state. */
  async read(id: string): Promise<ClosedCaseRefund | null> {
    const rc = await this.#case(id);
    if (rc.orderId == null || !this.deps.paymentsPresent()) return null;
    const open = !(await this.#hasEnded(rc));
    // Its own card shows a started settlement, the refund included.
    if (open && hasUnfinishedSettlement(rc)) return null;
    const record = await this.deps.refundRecords.findByIdempotencyKey(rc.id);
    return record ? this.#view(rc, record, open) : null;
  }

  async state(id: string, input: ClosedCaseRefundStatementRequest): Promise<ClosedCaseRefund> {
    const found = await this.#case(id);
    if (found.orderId == null) throw refundStatementRefused(found, 'case_open');
    // The lock a settlement of the order takes: what is stated here and another
    // refund are decided one after the other.
    return withOrderSettlementLock(this.deps.emFactory(), found.orderId, async () => {
      // Read again: the settlement this waited for may have ended the case.
      const rc = await this.#case(id);
      if (!(await this.#hasEnded(rc))) return this.#takeBack(rc, input);
      const record = await this.deps.refundRecords.findByIdempotencyKey(rc.id);
      if (record?.statement) throw await this.#alreadyStated(rc, record.statement);
      // What the provider reported after a statement cannot be stated away.
      if (record?.state !== 'pending' || record.reportedAfterStatement) throw refundStatementRefused(rc, 'none_unconfirmed');
      const stated = input.outcome === 'made' ? await this.#made(rc, record, input) : await this.#notMade(rc, record, input);
      const now = await this.deps.refundRecords.findByIdempotencyKey(rc.id);
      if (!stated) {
        // The provider's report came between the read above and the write.
        if (now?.state === 'pending' && input.outcome === 'not_made') this.#refuseUnseenReport(rc, now, input.reportedSeen);
        throw refundStatementRefused(rc, 'none_unconfirmed');
      }
      return this.#view(rc, now!) as Promise<ClosedCaseRefund>;
    });
  }

  /** On an open case only a started settlement is taken back; anything else is stated when the case is settled. */
  async #takeBack(rc: ClosedCase, input: ClosedCaseRefundStatementRequest): Promise<ClosedCaseRefund> {
    if (input.outcome !== 'not_made' || !hasUnfinishedSettlement(rc)) throw refundStatementRefused(rc, 'case_open');
    // Refused as switched off (503) while `payments` is, not as a refund nothing is known of.
    await this.deps.refundRecords.findByIdempotencyKey(rc.id);
    await this.deps.settlement.takeBackUnfinishedRefund(rc, { reason: input.reason });
    return this.#show((await this.deps.refundRecords.findByIdempotencyKey(rc.id))!, true);
  }

  async #made(
    rc: ReturnCase,
    record: PaymentRefundRecordView,
    input: Extract<ClosedCaseRefundStatementRequest, { outcome: 'made' }>,
  ): Promise<boolean> {
    const zone = await this.deps.resolveTimeZone(rc.salesChannelId);
    if (input.date > isoDay(new Date(), zone)) throw refundStatementRefused(rc, 'future_date');
    if (record.askedAt && input.date < isoDay(new Date(record.askedAt), zone)) throw refundStatementRefused(rc, 'before_request');
    return this.deps.paymentRefund.stateMade(rc.id, {
      externalReference: input.reference,
      refundedOn: input.date,
      reason: input.reason,
    });
  }

  /** Nothing is paid under this key any more, so a refund the provider reports does not refuse it, once the operator has seen it. */
  #notMade(
    rc: ReturnCase,
    record: PaymentRefundRecordView,
    input: Extract<ClosedCaseRefundStatementRequest, { outcome: 'not_made' }>,
  ): Promise<boolean> {
    this.#refuseUnseenReport(rc, record, input.reportedSeen);
    return this.deps.paymentRefund.stateNotMade(rc.id, {
      reason: input.reason,
      ...(input.reportedSeen === undefined ? {} : { despiteReported: roundHalfUp(input.reportedSeen) }),
    });
  }

  /** The operator said "not this refund" of the amount they saw, and of no other. */
  #refuseUnseenReport(rc: ReturnCase, record: PaymentRefundRecordView, seen: number | undefined): void {
    if (compareDecimals(record.reported, 0) <= 0 || compareDecimals(record.reported, seen ?? 0) === 0) return;
    throw refundStatementRefused(rc, 'partly_reported', { amount: Number(record.amount), reported: Number(record.reported) });
  }

  async #case(id: string): Promise<ClosedCase> {
    const rc = isUuidShape(id) ? await this.deps.emFactory().findOne(ReturnCase, { id }) : null;
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    return rc as ClosedCase;
  }

  /** Settled, or in a status no settlement follows. A case without a platform order asks no gateway. */
  async #hasEnded(rc: ReturnCase): Promise<boolean> {
    if (rc.orderId == null) return false;
    if (rc.resolutionType != null || rc.statusCode === RETURN_STATUS_RESOLVED) return true;
    return (await this.deps.graphService.loadGraph()).isTerminal(rc.statusCode);
  }

  async #view(rc: ReturnCase, record: PaymentRefundRecordView, open = false): Promise<ClosedCaseRefund | null> {
    const { statement } = record;
    // On an open case the settlement form asks about the refund: here only what was stated of it.
    if (open) return record.state !== 'issued' && (statement || record.reportedAfterStatement) ? this.#show(record, true) : null;
    // Settled by this very refund: only that the provider reports more than the platform accounts for.
    if (!statement && record.state === 'issued' && rc.resolutionType === 'refund') {
      return record.excess ? { ...(await this.#show(record, false)), outcome: 'settled' } : null;
    }
    // Refused for certain: nothing to say.
    if (!statement && record.state !== 'pending' && !(record.state === 'issued' && rc.resolutionType !== 'refund')) return null;
    return this.#show(record, false);
  }

  async #show(record: PaymentRefundRecordView, open: boolean): Promise<ClosedCaseRefund> {
    const { statement } = record;
    return {
      ...(open ? { open: true as const } : {}),
      ...(record.excess ? { excess: record.excess } : {}),
      ...(record.reportedAfterStatement ? { reportedAfterStatement: true as const } : {}),
      outcome: record.state === 'pending' ? 'unconfirmed' : record.state === 'issued' ? 'made' : 'not_made',
      amount: Number(record.amount),
      currency: record.currency,
      askedAt: record.askedAt ?? null,
      reported: Number(record.reported),
      ...(record.otherStatedMade ? { otherStatedMade: true as const } : {}),
      ...(record.reportedOnOtherPayments ? { reportedOnOtherPayments: record.reportedOnOtherPayments } : {}),
      statement: statement
        ? {
            by: await this.#nameOf(statement.by),
            at: statement.at,
            reason: statement.reason,
            reference: statement.externalReference ?? null,
            date: statement.refundedOn ?? null,
          }
        : null,
    };
  }

  async #alreadyStated(rc: ReturnCase, statement: NonNullable<PaymentRefundRecordView['statement']>): Promise<HttpError> {
    return refundStatementRefused(rc, 'already_stated', null, {
      statedBy: (await this.#nameOf(statement.by)) ?? '—',
      statedOn: isoDay(new Date(statement.at), await this.deps.resolveTimeZone(rc.salesChannelId)),
    });
  }

  async #nameOf(adminUserId: string | null): Promise<string | null> {
    if (!adminUserId || !this.deps.adminUsers) return null;
    const [admin] = await this.deps.adminUsers.findByIds([adminUserId]);
    return admin ? `${admin.firstName} ${admin.lastName}`.trim() || admin.email : null;
  }
}
