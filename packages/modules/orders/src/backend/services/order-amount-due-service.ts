import type { EntityManager } from '@mikro-orm/postgresql';
import { isUuidShape, unmatchedPaymentsOf, type OrderAmountDue, type OrderAmountDueReadPort, type UnmatchedPayment } from '@endora-commerce/contracts';
import { amountDueOf } from '../domain/amount-due.js';
import { Order } from '../entities/order.entity.js';
import { OrderOverpaymentReturn } from '../entities/order-overpayment-return.entity.js';
import { paymentIsRecorded } from './order-return-context.js';
import type { OrderRefundMarkFacts } from './order-refund-mark-service.js';

/**
 * `orderAmountDueReadPort` (issue #3757). Worked out from the settled returns on every read, never
 * stored: a decision taken back leaves nothing to undo. What an operator gave back is read beside
 * them (issue #3765); a caller reaches it only by an order it may read.
 */
export class OrderAmountDueService implements OrderAmountDueReadPort {
  constructor(
    private readonly deps: { readonly emFactory: () => EntityManager; readonly facts: OrderRefundMarkFacts },
  ) {}

  async of(order: Pick<Order, 'id' | 'total'>): Promise<OrderAmountDue | null> {
    const refunds = (await this.deps.facts.returns()?.listForOrder(order.id)) ?? [];
    if (!refunds.some((refund) => refund.amountDueLowered !== undefined)) return null;
    const payments = (await this.deps.facts.payments()?.listByOrderId(order.id)) ?? [];
    const returns = await this.deps
      .emFactory()
      .find(OrderOverpaymentReturn, { orderId: order.id, withdrawnAt: null }, { orderBy: { createdAt: 'asc', id: 'asc' } });
    return amountDueOf({
      total: order.total,
      payments,
      refunds,
      returns: returns.map((row) => ({ id: row.id, amount: Number(row.amount), returnedOn: row.returnedOn })),
    });
  }

  /** Issue #3765 — money reported for an order with no recorded payment that matched no amount due. */
  async unmatchedPayments(order: Pick<Order, 'id' | 'paymentStatus'>): Promise<UnmatchedPayment[]> {
    if (paymentIsRecorded(order.paymentStatus)) return [];
    return unmatchedPaymentsOf((await this.deps.facts.payments()?.listByOrderId(order.id)) ?? []);
  }

  async findByOrderId(orderId: string): Promise<OrderAmountDue | null> {
    const order = isUuidShape(orderId) ? await this.deps.emFactory().findOne(Order, { id: orderId }) : null;
    return order ? this.of(order) : null;
  }
}
