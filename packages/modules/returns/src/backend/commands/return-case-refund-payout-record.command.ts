import { LockMode } from '@mikro-orm/core';
import type { Command } from '@endora-commerce/platform/commands';
import { Refund } from '../entities/refund.entity.js';

/** The Command that confirms a refund's payout, or takes the confirmation back (issue #905). */
export const RETURN_CASE_REFUND_PAYOUT_RECORD_ACTION = 'return_case.refund_payout.record';

export interface RecordRefundPayoutInput {
  readonly returnCaseId: string;
  readonly refundId: string;
  readonly paidOut: boolean;
}

/**
 * `return_case.refund_payout.record` — the refund by id and whether its payout
 * is confirmed: names and structure only (#470). Under the row's lock, so two
 * confirmations write one date, the first; a repeat writes and records nothing.
 */
export function makeRecordRefundPayoutCommand(input: RecordRefundPayoutInput): Command<void> {
  return {
    action: RETURN_CASE_REFUND_PAYOUT_RECORD_ACTION,
    objectType: 'return_case',
    objectId: input.returnCaseId,
    run: async ({ em, actor }) => {
      const row = await em.findOneOrFail(Refund, { id: input.refundId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      const before = row.paidOutAt != null;
      if (before === input.paidOut) return { result: undefined, skipAudit: true };
      row.paidOutAt = input.paidOut ? new Date() : null;
      row.paidOutByAdminUserId = input.paidOut ? (actor.actorAdminUserId ?? null) : null;
      await em.flush();
      return {
        result: undefined,
        before: { refundId: row.id, paidOut: before },
        after: { refundId: row.id, paidOut: input.paidOut },
      };
    },
  };
}
