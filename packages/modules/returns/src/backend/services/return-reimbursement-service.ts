import { LockMode, type FilterQuery } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import type {
  AdminUserReadPort,
  ReimbursementFilter,
  ReturnReimbursement,
  ReturnReimbursementDetail,
  WithdrawalReceivedAtRequest,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { dueSoonUntil, nothingComesBack, reimbursementDueAt, reimbursementState } from '../domain/reimbursement-deadline.js';
import { Refund } from '../entities/refund.entity.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import { adminNameOf } from './authorizer-names.js';

export interface ReturnReimbursementServiceDeps {
  commandBus: Pick<CommandBus, 'run'>;
  /** `returns.time_zone` of the case's channel. */
  resolveTimeZone: (salesChannelId: string) => Promise<string>;
  /** Injected for deterministic tests; defaults to `new Date()`. */
  now?: () => Date;
}

/**
 * ReturnReimbursementService — issue #905, design D2: what an operator states
 * about the deadline to reimburse a consumer's withdrawal. Each write is one
 * Command (Principle XIII); its audit entry holds the dates and the fact, never
 * the note or the reason, which stay on the case.
 */
export class ReturnReimbursementService {
  constructor(private readonly deps: ReturnReimbursementServiceDeps) {}

  /**
   * The withdrawal reached the shop before the case was filed, for example by
   * e-mail. Up to the filing, so a mistake can be corrected; never later, which
   * would hide an obligation.
   */
  async setReceivedAt(id: string, input: WithdrawalReceivedAtRequest): Promise<void> {
    await this.#onWithdrawal(id, 'return_case.withdrawal_received_at.set', async (rc) => {
      // Its day is part of the mark (issue #3722).
      if (rc.withdrawalMarkedAt) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'The day a marked withdrawal was received is changed with its mark.', {
          code: 'withdrawal_marked',
        });
      }
      const receivedAt = new Date(input.receivedAt);
      if (receivedAt.getTime() > rc.submittedAt.getTime()) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'The withdrawal cannot be received after the return was filed.', {
          code: 'received_after_submission',
        });
      }
      const before = { at: rc.withdrawalReceivedAt?.toISOString() ?? null };
      rc.withdrawalReceivedAt = receivedAt;
      rc.withdrawalReceivedNote = input.note;
      rc.reimbursementDueAt = reimbursementDueAt(receivedAt, await this.deps.resolveTimeZone(rc.salesChannelId));
      // Another deadline: the bell may announce it anew.
      rc.reimbursementNotifiedState = null;
      return { before, after: { at: receivedAt.toISOString() } };
    });
  }

  /**
   * Take the case out of the deadline, or put it back (`reason: null`). A
   * personal account can buy as a business, which only the operator can tell;
   * the reason is kept. Nothing else about the case changes.
   */
  async setExclusion(id: string, reason: string | null): Promise<void> {
    await this.#onWithdrawal(id, 'return_case.reimbursement_exclusion.set', async (rc, adminUserId) => {
      const before = { excluded: rc.reimbursementExcludedAt != null };
      // The reason is cleared with the customer's personal data, so the date says whether the case is excluded.
      if (reason === null ? !rc.reimbursementExcludedAt : reason === rc.reimbursementExcludedReason) return null;
      rc.reimbursementExcludedAt = reason === null ? null : this.deps.now ? this.deps.now() : new Date();
      rc.reimbursementExcludedReason = reason;
      rc.reimbursementExcludedByAdminUserId = reason === null ? null : adminUserId;
      return { before, after: { excluded: reason !== null } };
    });
  }

  /**
   * Say that no goods come back, so that the refund no longer waits for them, or
   * (`reason: null`) that they do. The shop cannot always know; the operator can.
   */
  async setGoodsNotExpected(id: string, reason: string | null): Promise<void> {
    await this.#onWithdrawal(id, 'return_case.goods_not_expected.set', async (rc, adminUserId) => {
      if (reason !== null && (rc.goodsReceivedAt || rc.returnProofAt)) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Goods of this return came back or are on their way.', { code: 'goods_on_record' });
      }
      const before = { goodsNotExpected: rc.goodsNotExpected, hasReason: rc.goodsNotExpectedReason != null };
      if (reason === null ? !rc.goodsNotExpected : rc.goodsNotExpected && reason === rc.goodsNotExpectedReason) return null;
      rc.goodsNotExpected = reason !== null;
      rc.goodsNotExpectedReason = reason;
      rc.goodsStatedAt = this.deps.now ? this.deps.now() : new Date();
      rc.goodsStatedByAdminUserId = adminUserId;
      return { before, after: { goodsNotExpected: rc.goodsNotExpected, hasReason: reason !== null } };
    });
  }

  /** One audited write on a consumer withdrawal; `null` from `write` changes nothing and records nothing. */
  async #onWithdrawal(
    id: string,
    action: string,
    write: (
      rc: ReturnCase,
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
        if (rc.consumerWithdrawal !== true) {
          throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Only a consumer withdrawal has a deadline to be reimbursed.', {
            code: 'not_consumer_withdrawal',
          });
        }
        const states = await write(rc, actor.actorAdminUserId);
        if (!states) return { result: undefined, skipAudit: true };
        await em.flush();
        return { result: undefined, ...states };
      },
    });
  }
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
}

/** Whether a refund waits for a person to send it, or to confirm that they did. */
export const isPayoutPending = (refund: Pick<Refund, 'payoutDue' | 'paidOutAt'> | null): boolean =>
  refund?.payoutDue === true && refund.paidOutAt == null;

/** The deadline as a row of the list shows it, or `null` when there is nothing left to do about it. */
export function reimbursementOf(rc: ReturnCase, at: { payoutPending: boolean; closed: boolean; now: Date; nothingOwed?: boolean }): ReturnReimbursement | null {
  const state = reimbursementState({ ...caseFacts(rc), ...at }, at.now);
  if (state === null || state === 'reimbursed') return null;
  return { state, dueAt: rc.reimbursementDueAt!.toISOString(), pastDue: rc.reimbursementDueAt!.getTime() < at.now.getTime() };
}

/** The deadline as the case shows it to the operator; `null` on a case that has none. */
export async function reimbursementDetailOf(
  rc: ReturnCase,
  at: { payoutPending: boolean; closed: boolean; now: Date; nothingOwed?: boolean },
  adminUsers: Pick<AdminUserReadPort, 'findByIds'> | undefined,
): Promise<ReturnReimbursementDetail | null> {
  if (rc.consumerWithdrawal !== true || !rc.reimbursementDueAt) return null;
  const open = reimbursementOf(rc, at);
  return {
    state: open?.state ?? reimbursementState({ ...caseFacts(rc), ...at }, at.now),
    dueAt: rc.reimbursementDueAt.toISOString(),
    pastDue: open?.pastDue ?? false,
    ...(at.nothingOwed && !rc.resolutionType && !rc.settlementDecidedAt && !at.closed ? { nothingOwed: true as const } : {}),
    // Lost on a marked case whose customer's data was erased before issue #3778.
    receivedAt: rc.withdrawalReceivedAt?.toISOString() ?? (rc.withdrawalMarkedAt ? null : rc.submittedAt.toISOString()),
    receivedNote: rc.withdrawalReceivedNote ?? null,
    goodsNotExpected: nothingComesBack(rc),
    goodsStatement: rc.goodsStatedAt
      ? {
          at: rc.goodsStatedAt.toISOString(),
          notExpected: rc.goodsNotExpected,
          reason: rc.goodsNotExpectedReason ?? '',
          by: await adminNameOf(adminUsers, rc.goodsStatedByAdminUserId),
        }
      : null,
    excluded: rc.reimbursementExcludedAt
      ? {
          at: rc.reimbursementExcludedAt.toISOString(),
          reason: rc.reimbursementExcludedReason ?? '',
          by: await adminNameOf(adminUsers, rc.reimbursementExcludedByAdminUserId),
        }
      : null,
  };
}

const caseFacts = (rc: ReturnCase) => ({
  consumerWithdrawal: rc.consumerWithdrawal ?? null,
  reimbursementDueAt: rc.reimbursementDueAt ?? null,
  reimbursementExcludedAt: rc.reimbursementExcludedAt ?? null,
  goodsReceivedAt: rc.goodsReceivedAt ?? null,
  returnProofAt: rc.returnProofAt ?? null,
  goodsNotExpected: rc.goodsNotExpected,
  nothingOwed: rc.nothingOwed,
  resolutionType: rc.resolutionType ?? null,
  settlementDecidedAt: rc.settlementDecidedAt ?? null,
});

/** The refunds, of `among` or of all, that wait for a person: their cases' ids. */
export async function payoutsPending(em: EntityManager, among?: readonly string[]): Promise<Set<string>> {
  const refunds = await em.find(
    Refund,
    { payoutDue: true, paidOutAt: null, ...(among ? { returnCaseId: { $in: [...among] } } : {}) },
    { fields: ['returnCaseId'] },
  );
  return new Set(refunds.map((r) => r.returnCaseId));
}

/**
 * {@link reimbursementState} as a condition of the list, for the states asked
 * for. `backend/test/integration/returns/reimbursement-deadline.test.ts` holds the two to each other.
 */
export async function reimbursementWhere(
  em: EntityManager,
  states: readonly ReimbursementFilter[],
  at: { terminalCodes: string[]; now: Date },
): Promise<FilterQuery<ReturnCase>> {
  const unsettled = { resolutionType: null, settlementDecidedAt: null, nothingOwed: false, statusCode: { $nin: at.terminalCodes } };
  const goodsIn = { $or: [{ goodsReceivedAt: { $ne: null } }, { returnProofAt: { $ne: null } }, { goodsNotExpected: true }] };
  const soon = dueSoonUntil(at.now);
  const conditions: Record<ReimbursementFilter, () => FilterQuery<ReturnCase> | Promise<FilterQuery<ReturnCase>>> = {
    awaiting_goods: () => ({ ...unsettled, goodsReceivedAt: null, returnProofAt: null, goodsNotExpected: false }),
    on_track: () => ({ $and: [unsettled, goodsIn, { reimbursementDueAt: { $gt: soon } }] }),
    due_soon: () => ({ $and: [unsettled, goodsIn, { reimbursementDueAt: { $gte: at.now, $lte: soon } }] }),
    overdue: () => ({ $and: [unsettled, goodsIn, { reimbursementDueAt: { $lt: at.now } }] }),
    payout_pending: async () => ({ resolutionType: { $ne: null }, id: { $in: [...(await payoutsPending(em))] } }),
    settlement_unfinished: () => ({ resolutionType: null, settlementDecidedAt: { $ne: null } }),
  };
  const asked: FilterQuery<ReturnCase>[] = [];
  for (const state of new Set(states)) asked.push(await conditions[state]());
  return {
    $and: [{ consumerWithdrawal: true, reimbursementDueAt: { $ne: null }, reimbursementExcludedAt: null }, { $or: asked }],
  };
}
