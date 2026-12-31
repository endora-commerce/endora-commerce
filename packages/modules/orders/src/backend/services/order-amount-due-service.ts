import type { EntityManager } from '@mikro-orm/postgresql';
import { isUuidShape, unmatchedPaymentsOf, type OrderAmountDue, type OrderAmountDueReadPort, type OrderSecondPayment, type UnmatchedPayment } from '@endora-commerce/contracts';
import { amountDueOf, secondPaymentOf } from '../domain/amount-due.js';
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
    return amountDueOf({ total: order.total, payments, refunds, returns: await this.#returnsOf(order.id) });
  }

  /** Issue #3807 — what is said of an order that more than one payment paid. */
  async secondPayment(order: Pick<Order, 'id' | 'total' | 'paymentStatus'>): Promise<OrderSecondPayment | null> {
    const payments = (await this.deps.facts.payments()?.listByOrderId(order.id)) ?? [];
    if (payments.length < 2) return null;
    const refunds = (await this.deps.facts.returns()?.listForOrder(order.id)) ?? [];
    return secondPaymentOf({ total: order.total, paymentStatus: order.paymentStatus, payments, refunds, returns: await this.#returnsOf(order.id) });
  }

  /** Issue #3765 — money reported for an order with no recorded payment that matched no amount due. */
  async unmatchedPayments(order: Pick<Order, 'id' | 'paymentStatus'>): Promise<UnmatchedPayment[]> {
    if (paymentIsRecorded(order.paymentStatus)) return [];
    return unmatchedPaymentsOf((await this.deps.facts.payments()?.listByOrderId(order.id)) ?? []);
  }

  async findByOrderId(orderId: string): Promise<OrderAmountDue | null> {
    const order = await this.#load(orderId);
    return order ? this.of(order) : null;
  }

  async findSecondPayment(orderId: string): Promise<OrderSecondPayment | null> {
    const order = await this.#load(orderId);
    return order ? this.secondPayment(order) : null;
  }

  async #load(orderId: string): Promise<Order | null> {
    return isUuidShape(orderId) ? this.deps.emFactory().findOne(Order, { id: orderId }) : null;
  }

  async #returnsOf(orderId: string): Promise<{ id: string; amount: number; returnedOn: string }[]> {
    const rows = await this.deps
      .emFactory()
      .find(OrderOverpaymentReturn, { orderId, withdrawnAt: null }, { orderBy: { createdAt: 'asc', id: 'asc' } });
    return rows.map((row) => ({ id: row.id, amount: Number(row.amount), returnedOn: row.returnedOn }));
  }
}
