import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderReturnContext, OrderReturnContextPort } from '@endora-commerce/contracts';
import { ReturnCase } from '../entities/return-case.entity.js';
import { Refund } from '../entities/refund.entity.js';

/** Issue #3757 — no payment is recorded for the order, and no credit limit stands for one. */
export const paymentMissing = (context: Pick<OrderReturnContext, 'paymentRecorded' | 'owedOnCreditLimit'>): boolean =>
  context.paymentRecorded === false && !context.owedOnCreditLimit;

/**
 * Whether the shop has received nothing for the order, so a return of it owes the customer
 * nothing (issue #905): by the settlement's own rule, and not when a refund of another of its cases
 * was paid out, for the operator then stated that the money had arrived. An order that cannot be
 * read is taken as paid: the deadline then stays.
 */
export async function nothingIsOwed(em: EntityManager, orderId: string, context: OrderReturnContext | null): Promise<boolean> {
  if (!context || !paymentMissing(context)) return false;
  return !(await ordersPaidOutOf(em, [orderId])).has(orderId);
}

/** Of `orderIds`, those of which a case paid a refund out. */
async function ordersPaidOutOf(em: EntityManager, orderIds: readonly string[]): Promise<ReadonlySet<string>> {
  const cases = await em.find(ReturnCase, { orderId: { $in: [...orderIds] } }, { fields: ['id', 'orderId'] });
  const refunds = await em.find(
    Refund,
    { returnCaseId: { $in: cases.map((c) => c.id) }, amountDueLowered: null, amount: { $gt: '0' } },
    { fields: ['returnCaseId'] },
  );
  const paidOut = new Set(refunds.map((r) => r.returnCaseId));
  return new Set(cases.filter((c) => paidOut.has(c.id)).map((c) => c.orderId!));
}

/**
 * The same of the cases of a list (issue #3889), with one read of their orders: the orders nothing
 * was received for. Only of cases that are not settled, for a settled one shows its refund.
 */
export async function ordersOwingNothing(
  em: EntityManager,
  cases: ReadonlyArray<Pick<ReturnCase, 'orderId' | 'resolutionType'>>,
  orders: Pick<OrderReturnContextPort, 'ordersWithoutPayment'>,
): Promise<ReadonlySet<string>> {
  const ids = [...new Set(cases.flatMap((rc) => (rc.orderId != null && !rc.resolutionType ? [rc.orderId] : [])))];
  if (ids.length === 0) return new Set();
  const unpaid = await orders.ordersWithoutPayment(ids);
  if (unpaid.size === 0) return unpaid;
  const paidOut = await ordersPaidOutOf(em, [...unpaid]);
  return new Set([...unpaid].filter((id) => !paidOut.has(id)));
}

/** The same, of a case as it is now. */
export async function nothingIsOwedFor(
  em: EntityManager,
  rc: Pick<ReturnCase, 'orderId'>,
  orders: Pick<OrderReturnContextPort, 'getReturnContext'>,
): Promise<boolean> {
  return rc.orderId != null && nothingIsOwed(em, rc.orderId, await orders.getReturnContext(rc.orderId));
}

/** Judges a locked case again, records what it finds, and answers whether nothing is owed. */
export async function judgeOwed(
  em: EntityManager,
  rc: ReturnCase,
  orders: Pick<OrderReturnContextPort, 'getReturnContext'>,
): Promise<boolean> {
  const nothingOwed = await nothingIsOwedFor(em, rc, orders);
  if (rc.nothingOwed !== nothingOwed) {
    // command-coverage-ignore: read from the order's payment, whose own Command is audited
    rc.nothingOwed = nothingOwed;
    await em.flush();
  }
  return nothingOwed;
}
