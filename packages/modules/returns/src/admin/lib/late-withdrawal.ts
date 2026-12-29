import type { ReturnCaseDetail } from '@endora-commerce/contracts';

/**
 * Whether a consumer sent the withdrawal after the statutory 14 days (issue #905), and when these ended.
 * `inShopPeriod`: the shop's own, longer return period was still running, as the case recorded when it was
 * filed. `null`: in time, not a consumer withdrawal, or filed without a statement. An earlier date received
 * that an operator set counts instead of the date of the statement.
 */
export function lateWithdrawal(
  rc: Pick<ReturnCaseDetail, 'consumerWithdrawal' | 'withdrawalStatement' | 'freeReturnEligible' | 'reimbursement'>,
): { readonly endedAt: string; readonly inShopPeriod: boolean } | null {
  const statement = rc.withdrawalStatement;
  if (rc.consumerWithdrawal !== true || !statement || statement.withinStatutoryPeriod || statement.periodEndsAt === null) return null;
  const receivedAt = rc.reimbursement?.receivedAt;
  if (receivedAt !== undefined && Date.parse(receivedAt) <= Date.parse(statement.periodEndsAt)) return null;
  return { endedAt: statement.periodEndsAt, inShopPeriod: rc.freeReturnEligible };
}
