import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderAmountDueReadPort, PaymentReadPort, PaymentRecord } from '@endora-commerce/contracts';
import { differenceDueAt, differenceShareOf } from '../domain/reimbursement-deadline.js';
import { Refund } from '../entities/refund.entity.js';
import { ReturnCase } from '../entities/return-case.entity.js';

/** What is read to judge a late payment, all through ports of their owners (issue #3887). */
export interface LateDifferenceDeps {
  /** `orders`: what the order's returns left to pay, and what was paid above it, less what an operator gave back (#3765). */
  readonly orderAmountDue: Pick<OrderAmountDueReadPort, 'findByOrderId'>;
  /** `payments`: the order's payment attempts, for the day the money came; `null` while `payments` is off. */
  readonly payments: () => Pick<PaymentReadPort, 'listByOrderId'> | null;
  /** `returns.time_zone` of the case's channel. */
  readonly resolveTimeZone: (salesChannelId: string) => Promise<string>;
}

/** A difference a late payment left owed to the consumer, and by when it is to be given back. */
export interface LateDifference {
  readonly owed: number;
  /** When the payment that took more than was left to pay was received. */
  readonly paidAt: Date;
  readonly dueAt: Date;
}

/** A payment that took the money, as `orders` counts it in what was paid. */
const CAPTURED: ReadonlySet<PaymentRecord['status']> = new Set(['paid', 'partially_refunded', 'refunded']);

/**
 * Issue #3887 — whether a consumer's withdrawal settled with nothing paid out (#3757) owes the consumer
 * a part of the difference a payment received later left on the order, and by when: the same days as
 * for any withdrawal, from the day that payment was received. Each case of the order that lowered the
 * amount to pay takes up to what it lowered, the earliest settled first. `null` when nothing is owed,
 * when the case is not such a withdrawal, or while `payments` is off.
 */
export async function lateDifferenceOf(
  em: EntityManager,
  rc: Pick<ReturnCase, 'id' | 'orderId' | 'consumerWithdrawal' | 'resolutionType' | 'salesChannelId'>,
  deps: LateDifferenceDeps,
): Promise<LateDifference | null> {
  if (rc.consumerWithdrawal !== true || rc.orderId == null || !rc.resolutionType) return null;
  const lowered = await loweredOfOrder(em, rc.orderId);
  if (!lowered.some((entry) => entry.returnCaseId === rc.id)) return null;
  const owedOnOrder = (await deps.orderAmountDue.findByOrderId(rc.orderId))?.overpaid?.owed;
  if (!owedOnOrder) return null;
  const owed = differenceShareOf(owedOnOrder, lowered, rc.id);
  if (owed <= 0) return null;
  const payments = deps.payments();
  if (!payments) return null;
  const paidAt = latestCapture(await payments.listByOrderId(rc.orderId));
  if (!paidAt) return null;
  return { owed, paidAt, dueAt: differenceDueAt(paidAt, await deps.resolveTimeZone(rc.salesChannelId)) };
}

/** What each case of the order lowered the amount to pay by, by its last refund attempt, the earliest settled first. */
async function loweredOfOrder(em: EntityManager, orderId: string): Promise<Array<{ returnCaseId: string; lowered: number }>> {
  const cases = await em.find(ReturnCase, { orderId }, { fields: ['id'] });
  if (cases.length === 0) return [];
  const refunds = await em.find(
    Refund,
    { returnCaseId: { $in: cases.map((c) => c.id) } },
    { fields: ['returnCaseId', 'attemptNo', 'amountDueLowered', 'settlementState', 'createdAt'], orderBy: { createdAt: 'asc', id: 'asc' } },
  );
  const last = new Map<string, (typeof refunds)[number]>();
  for (const refund of refunds) {
    const seen = last.get(refund.returnCaseId);
    if (!seen || refund.attemptNo > seen.attemptNo) last.set(refund.returnCaseId, refund);
  }
  return [...last.values()]
    .filter((refund) => refund.amountDueLowered != null && refund.settlementState !== 'failed')
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((refund) => ({ returnCaseId: refund.returnCaseId, lowered: Number(refund.amountDueLowered) }));
}

/** When the last payment that took the money was received. */
function latestCapture(payments: readonly PaymentRecord[]): Date | null {
  let latest: Date | null = null;
  for (const payment of payments) {
    if (!CAPTURED.has(payment.status)) continue;
    const at = payment.paidAt ?? payment.updatedAt;
    if (!latest || at.getTime() > latest.getTime()) latest = at;
  }
  return latest;
}

/** The stored judgement of the hourly pass: what the list and the bell go by. */
export const storedDifferenceOf = (rc: Pick<ReturnCase, 'differenceOwed' | 'differenceDueAt'>): Pick<LateDifference, 'owed' | 'dueAt'> | null =>
  rc.differenceOwed != null && rc.differenceDueAt ? { owed: Number(rc.differenceOwed), dueAt: rc.differenceDueAt } : null;
