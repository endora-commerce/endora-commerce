import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderReturnContext, OrderReturnContextPort } from '@endora-commerce/contracts';
import { ReturnCase } from '../entities/return-case.entity.js';
import { Refund } from '../entities/refund.entity.js';

/** Issue #3757 — no payment is recorded for the order, and no credit limit stands for one. */
export const paymentMissing = (context: Pick<OrderReturnContext, 'paymentRecorded' | 'owedOnCreditLimit'>): boolean =>
  context.paymentRecorded === false && !context.owedOnCreditLimit;

/**
 * Whether the shop has received nothing for the order, so a withdrawal from it owes the consumer
 * nothing (issue #905): by the settlement's own rule, and not when a refund of another of its cases
 * was paid out, for the operator then stated that the money had arrived. An order that cannot be
 * read is taken as paid: the deadline then stays.
 */
export async function nothingIsOwed(em: EntityManager, orderId: string, context: OrderReturnContext | null): Promise<boolean> {
  if (!context || !paymentMissing(context)) return false;
  const cases = await em.find(ReturnCase, { orderId }, { fields: ['id'] });
  return (await em.count(Refund, { returnCaseId: { $in: cases.map((c) => c.id) }, amountDueLowered: null, amount: { $gt: '0' } })) === 0;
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
