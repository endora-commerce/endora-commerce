/**
 * Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
 * until 30 days after payout). An exception to the erasure, for the number alone: the name, the
 * address and the notes still go at once.
 *
 * The number stays only on a consumer's withdrawal that can still end in a transfer — one that is not
 * settled yet and not marked as owing nothing (`nothing_owed`, issue #905), or settled with a refund
 * that a person sends and has not been marked as paid out, or was paid out less than
 * {@link ERASED_REFUND_ACCOUNT_DAYS} days ago. The days count from the payout
 * alone, closed or not. Everywhere else it goes: the case ended without a refund, was settled another
 * way, or nothing is owed.
 */
export const ERASED_REFUND_ACCOUNT_DAYS = 30;
const DAY_MS = 86_400_000;

export interface ErasedCaseFacts {
  readonly consumerWithdrawal?: boolean | null;
  readonly resolutionType?: string | null;
  readonly closedAt?: Date | null;
  /** Issue #905 — the case is marked as owing nothing (`return_cases.nothing_owed`). */
  readonly nothingOwed?: boolean | null;
}

/** The case's last refund attempt; `null` when it has none. */
export interface ErasedRefundFacts {
  readonly payoutDue: boolean;
  readonly paidOutAt?: Date | null;
}

/**
 * Issue #905 — whether a consumer's refund is owed, or can still be owed, by a transfer: the withdrawal
 * is not settled yet and not marked as owing nothing, or its refund is one a person sends and is not
 * marked as paid out. While it holds, the case takes a refund account number, and the erasure keeps one.
 */
export function refundMayStillBeOwed(rc: ErasedCaseFacts, lastRefund: ErasedRefundFacts | null): boolean {
  if (rc.consumerWithdrawal !== true) return false;
  if (rc.resolutionType == null && rc.closedAt == null && rc.nothingOwed !== true) return true;
  return lastRefund?.payoutDue === true && lastRefund.paidOutAt == null;
}

/** Whether an erased case keeps its refund account number at `now`: while a refund may still be owed, and 30 days after its payout. */
export function keepsRefundAccountOnErasure(rc: ErasedCaseFacts, lastRefund: ErasedRefundFacts | null, now: Date): boolean {
  if (refundMayStillBeOwed(rc, lastRefund)) return true;
  if (rc.consumerWithdrawal !== true || !lastRefund?.payoutDue || lastRefund.paidOutAt == null) return false;
  return lastRefund.paidOutAt.getTime() > now.getTime() - ERASED_REFUND_ACCOUNT_DAYS * DAY_MS;
}

/** Until when a kept number stays: 30 days after the payout; `null` while it is still to be made. */
export function erasedRefundAccountKeptUntil(lastRefund: ErasedRefundFacts | null): Date | null {
  if (!lastRefund?.payoutDue || lastRefund.paidOutAt == null) return null;
  return new Date(lastRefund.paidOutAt.getTime() + ERASED_REFUND_ACCOUNT_DAYS * DAY_MS);
}

/**
 * The same rule over `return_cases c`, for the passes that look for kept numbers by the case's state
 * (whatever `personal_data_erased_at` says): true where the number is still needed. One parameter, the
 * cutoff `now - 30 days`. Its rows are re-checked by {@link keepsRefundAccountOnErasure} under lock.
 */
export const KEPT_FOR_PAYOUT_SQL = `(c."consumer_withdrawal" is true and (
          (c."resolution_type" is null and c."closed_at" is null and not c."nothing_owed")
          or exists (
            select 1 from "refunds" r
            where r."return_case_id" = c."id"
              and r."payout_due"
              and (r."paid_out_at" is null or r."paid_out_at" > ?)
              and not exists (
                select 1 from "refunds" later
                where later."return_case_id" = c."id" and later."attempt_no" > r."attempt_no"
              )
          )
        ))`;

export const keptForPayoutCutoff = (now: Date): Date => new Date(now.getTime() - ERASED_REFUND_ACCOUNT_DAYS * DAY_MS);
