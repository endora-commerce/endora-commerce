import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import type {
  AdminUserReadPort,
  ConsumerWithdrawalMark,
  MarkConsumerWithdrawalRequest,
  OrderReturnContextPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { markDateRefusal } from '../domain/consumer-withdrawal.js';
import { reimbursementDueAt } from '../domain/reimbursement-deadline.js';
import { hasUnfinishedSettlement, settlementUnfinished } from '../domain/settlement-decision.js';
import { startOfDay } from '../domain/withdrawal-period.js';
import { Refund } from '../entities/refund.entity.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import { adminNameOf } from './authorizer-names.js';
import { dayIn } from './case-lines.js';
import { nothingIsOwed } from './money-owed.js';
import { goodsNeverSent, type GoodsExpectationDeps } from './goods-expectation.js';
import { clearConsent } from './return-refund-account-service.js';
import type { ReturnStatusGraphService } from './return-status-graph-service.js';

export interface ConsumerWithdrawalMarkServiceDeps {
  commandBus: Pick<CommandBus, 'run'>;
  /** The configured status graph: a terminal status closes the case. */
  graphService: Pick<ReturnStatusGraphService, 'loadGraph'>;
  orderContext: Pick<OrderReturnContextPort, 'getReturnContext'>;
  /** Whether the goods never left the shop (issue #905). */
  goods: GoodsExpectationDeps;
  /** `returns.time_zone` of the case's channel. */
  resolveTimeZone: (salesChannelId: string) => Promise<string>;
  /** Injected for deterministic tests; defaults to `new Date()`. */
  now?: () => Date;
}

/** What a mark and the statements it made possible leave on a case, as the audit entry of undoing it names them. */
const RECORDED = [
  'withdrawalMarkReason',
  'withdrawalReceivedAt',
  'goodsStatedAt',
  'reimbursementExcludedAt',
  'alternativeConsentResolution',
  'refundAccountNumber',
  'refundMethodConsentAt',
] as const;

/**
 * ConsumerWithdrawalMarkService — issue #3722. The withdrawal function is not
 * offered on a company's order, so a statement made for one reaches the shop by
 * e-mail or letter and the return is filed as any other. The operator says that
 * it is a consumer's withdrawal, why, and when the statement was received.
 *
 * The mark sets `consumerWithdrawal`, the one column every rule about a
 * consumer's withdrawal reads, and its deadline. It sends no e-mail: those of
 * the withdrawal function go by the statement it stores, which this case has
 * none of.
 *
 * Both writes are Commands (Principle XIII). Their entries say that a reason was
 * given and whether the day changed; the reason and the day stay on the case,
 * where the erasure of the customer's data finds them.
 */
export class ConsumerWithdrawalMarkService {
  constructor(private readonly deps: ConsumerWithdrawalMarkServiceDeps) {}

  /** Mark the return, or correct the reason and the day of its mark. Saying the same again writes nothing. */
  async mark(id: string, input: MarkConsumerWithdrawalRequest): Promise<void> {
    await this.#onOpenCase(id, 'return_case.consumer_withdrawal.mark', async (rc, em, adminUserId) => {
      if (rc.kind !== 'return' || !rc.orderId) {
        throw refused(422, 'Only a return of an order can be marked as a consumer withdrawal.', 'mark_not_a_return');
      }
      if (rc.consumerWithdrawal === true && !rc.withdrawalMarkedAt) {
        throw refused(422, 'This case is a consumer withdrawal already.', 'already_consumer_withdrawal');
      }
      if (rc.personalDataErasedAt) {
        throw refused(409, "The customer's personal data was erased, so nothing more is recorded about them.", 'personal_data_erased');
      }
      const order = await this.deps.orderContext.getReturnContext(rc.orderId);
      if (!order) throw refused(409, 'The order of this return cannot be read.', 'order_not_found');

      const now = this.deps.now ? this.deps.now() : new Date();
      const timeZone = await this.deps.resolveTimeZone(rc.salesChannelId);
      const refusal = markDateRefusal(input.receivedOn, { orderedOn: dayIn(order.placedAt, timeZone), today: dayIn(now, timeZone) });
      if (refusal) {
        throw refused(
          422,
          refusal === 'received_in_future' ? 'The statement cannot be received in the future.' : 'The statement cannot be received before the order was placed.',
          refusal,
        );
      }

      const receivedAt = startOfDay(input.receivedOn, timeZone);
      const receivedOnChanged = rc.withdrawalReceivedAt?.getTime() !== receivedAt.getTime();
      if (!receivedOnChanged && rc.withdrawalMarkReason === input.reason) return null;
      const before = snapshot(rc);
      // Judged as the withdrawal function does, once, at the moment of marking (issue #905).
      if (!rc.withdrawalMarkedAt) rc.goodsNotExpected = await goodsNeverSent(this.deps.goods, rc.orderId, order);
      rc.consumerWithdrawal = true;
      rc.nothingOwed = await nothingIsOwed(em, rc.orderId, order);
      rc.withdrawalMarkedAt = now;
      rc.withdrawalMarkedByAdminUserId = adminUserId;
      rc.withdrawalMarkReason = input.reason;
      if (receivedOnChanged) {
        rc.withdrawalReceivedAt = receivedAt;
        rc.reimbursementDueAt = reimbursementDueAt(receivedAt, timeZone);
        // Another deadline: the bell may announce it anew.
        rc.reimbursementNotifiedState = null;
      }
      return { before, after: { ...snapshot(rc), receivedOnChanged } };
    });
  }

  /**
   * Undo the mark, with everything only a consumer withdrawal holds: the
   * deadline, and what was recorded of the consumer's consents and account.
   * Undoing none writes nothing; what the withdrawal function filed has no mark.
   */
  async unmark(id: string): Promise<void> {
    await this.#onOpenCase(id, 'return_case.consumer_withdrawal.unmark', async (rc, em) => {
      if (!rc.withdrawalMarkedAt) return null;
      if ((await em.count(Refund, { returnCaseId: rc.id })) > 0) {
        throw refused(409, 'Money has moved for this case, so the mark can no longer be undone.', 'mark_frozen');
      }
      const before = snapshot(rc);
      const fields = RECORDED.filter((field) => rc[field] != null);
      rc.consumerWithdrawal = false;
      rc.withdrawalMarkedAt = null;
      rc.withdrawalMarkedByAdminUserId = null;
      rc.withdrawalMarkReason = null;
      rc.withdrawalReceivedAt = null;
      rc.goodsNotExpected = false;
      rc.nothingOwed = false;
      rc.goodsStatedAt = null;
      rc.goodsNotExpectedReason = null;
      rc.goodsStatedByAdminUserId = null;
      rc.reimbursementDueAt = null;
      rc.reimbursementNotifiedState = null;
      rc.reimbursementExcludedAt = null;
      rc.reimbursementExcludedReason = null;
      rc.reimbursementExcludedByAdminUserId = null;
      rc.alternativeConsentResolution = null;
      rc.alternativeConsentAt = null;
      rc.alternativeConsentNote = null;
      rc.alternativeConsentByAdminUserId = null;
      rc.alternativeConsentSource = null;
      rc.refundAccountNumber = null;
      rc.refundAccountRejected = null;
      clearConsent(rc);
      return { before, after: { ...snapshot(rc), fields } };
    });
  }

  /** One audited write on a case that is neither settled nor closed; `null` from `write` changes and records nothing. */
  async #onOpenCase(
    id: string,
    action: string,
    write: (
      rc: ReturnCase,
      em: EntityManager,
      adminUserId: string | null,
    ) => Promise<{ before: Record<string, unknown>; after: Record<string, unknown> } | null>,
  ): Promise<void> {
    if (!isUuidShape(id)) throw notFound();
    await this.deps.commandBus.run<void>({
      action,
      objectType: 'return_case',
      objectId: id,
      run: async ({ em, actor }) => {
        const rc = await em.findOne(ReturnCase, { id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!rc) throw notFound();
        if (rc.resolutionType) {
          throw refused(409, 'The case is settled: whether it is a consumer withdrawal can no longer change.', 'mark_frozen');
        }
        // Issue #2903 — the settlement was decided on what the case was then.
        if (hasUnfinishedSettlement(rc)) throw settlementUnfinished(rc);
        if ((await this.deps.graphService.loadGraph()).isTerminal(rc.statusCode)) {
          throw refused(409, 'This case is closed, so whether it is a consumer withdrawal can no longer change.', 'case_closed');
        }
        const states = await write(rc, em, actor.actorAdminUserId);
        if (!states) return { result: undefined, skipAudit: true };
        await em.flush();
        return { result: undefined, ...states };
      },
    });
  }
}

/** The mark as the case shows it to the operator; `null` on a case without one. */
export async function withdrawalMarkOf(
  rc: ReturnCase,
  resolveTimeZone: (salesChannelId: string) => Promise<string>,
  adminUsers: Pick<AdminUserReadPort, 'findByIds'> | undefined,
): Promise<ConsumerWithdrawalMark | null> {
  if (!rc.withdrawalMarkedAt) return null;
  return {
    receivedOn: rc.withdrawalReceivedAt ? dayIn(rc.withdrawalReceivedAt, await resolveTimeZone(rc.salesChannelId)) : null,
    reason: rc.withdrawalMarkReason ?? null,
    markedAt: rc.withdrawalMarkedAt.toISOString(),
    by: await adminNameOf(adminUsers, rc.withdrawalMarkedByAdminUserId),
  };
}

const snapshot = (rc: ReturnCase) => ({
  consumerWithdrawal: rc.consumerWithdrawal ?? null,
  hasReason: rc.withdrawalMarkReason != null,
});

function refused(status: 409 | 422, message: string, code: string): HttpError {
  return new HttpError(status, status === 409 ? ERROR_CODES.INVALID_TRANSITION : ERROR_CODES.VALIDATION_FAILED, message, { code });
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
}
