import type { EntityManager } from '@mikro-orm/postgresql';
import { isUuidShape, type OrderAmountDue, type OrderAmountDueReadPort } from '@endora-commerce/contracts';
import { amountDueOf } from '../domain/amount-due.js';
import { Order } from '../entities/order.entity.js';
import type { OrderRefundMarkFacts } from './order-refund-mark-service.js';

/**
 * `orderAmountDueReadPort` (issue #3757). Worked out from the settled returns on every read, never
 * stored: a decision taken back leaves nothing to undo.
 */
export class OrderAmountDueService implements OrderAmountDueReadPort {
  constructor(
    private readonly deps: { readonly emFactory: () => EntityManager; readonly facts: OrderRefundMarkFacts },
  ) {}

  async of(order: Pick<Order, 'id' | 'total'>): Promise<OrderAmountDue | null> {
    const refunds = (await this.deps.facts.returns()?.listForOrder(order.id)) ?? [];
    if (!refunds.some((refund) => refund.amountDueLowered !== undefined)) return null;
    const payments = (await this.deps.facts.payments()?.listByOrderId(order.id)) ?? [];
    return amountDueOf({ total: order.total, payments, refunds });
  }

  async findByOrderId(orderId: string): Promise<OrderAmountDue | null> {
    const order = isUuidShape(orderId) ? await this.deps.emFactory().findOne(Order, { id: orderId }) : null;
    return order ? this.of(order) : null;
  }
}
