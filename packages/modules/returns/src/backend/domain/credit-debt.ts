import { moneyDifference } from '@endora-commerce/contracts';
import type { Refund } from '../entities/refund.entity.js';

/** Two-place decimal strings. */
export interface CreditDebt {
  readonly lowered: string;
  readonly rest: string;
  /** A credit for an organization without a limit: `rest` raised none, so the shop settles it by hand. */
  readonly outstanding: boolean;
}

/**
 * Issue #3395 — how a settled refund or credit met a credit limit; `null` for a
 * plain refund or credit, which paid out or granted its whole amount.
 */
export function creditDebtOf(
  refund: Pick<Refund, 'amount' | 'resolutionType' | 'creditDebtLowered' | 'creditLimitTopupApplied'> | null | undefined,
): CreditDebt | null {
  if (!refund) return null;
  const outstanding = refund.resolutionType === 'credit' && !refund.creditLimitTopupApplied;
  if (refund.creditDebtLowered == null && !outstanding) return null;
  const lowered = refund.creditDebtLowered ?? '0.00';
  return { lowered, rest: moneyDifference(refund.amount, lowered), outstanding };
}
