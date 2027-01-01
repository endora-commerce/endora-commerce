import type { EntityManager } from '@mikro-orm/postgresql';
import { isUuidShape, moneySum, totalLessLowered, unmatchedPaymentsOf, type OrderAmountDue, type OrderAmountDueReadPort, type OrderSecondPayment, type UnmatchedPayment } from '@endora-commerce/contracts';
import { amountDueOf, secondPaymentOf } from '../domain/amount-due.js';
import { paidByHandTooOf, paymentBesideTheMark } from '../domain/paid-by-hand-too.js';
import { Order } from '../entities/order.entity.js';
import { OrderExtraPaymentReturn } from '../entities/order-extra-payment-return.entity.js';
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
    if (payments.length < 2 && !payments.some((payment) => payment.receivedAfter)) return null;
    const refunds = (await this.deps.facts.returns()?.listForOrder(order.id)) ?? [];
    const since = payments.flatMap((payment) => (payment.receivedAfter && payment.paidAt ? [payment.paidAt.getTime()] : []));
    const rows = await this.#returnRowsOf(order.id);
    const said = secondPaymentOf({
      total: order.total,
      paymentStatus: order.paymentStatus,
      payments,
      refunds,
      returns: rows.map(toOverpaymentReturn),
      returnedSince: moneySum(rows.filter((row) => row.createdAt.getTime() >= Math.min(...since)).map((row) => row.amount)),
    });
    if (!payments.some((payment) => payment.receivedAfter === 'paid_by_hand')) return said;
    const byHand = paidByHandTooOf({ paymentStatus: order.paymentStatus, payments, refunds, returns: await this.#extraPaymentReturnsOf(order.id) });
    return byHand ? { ...(said ?? { paid: byHand.paid, due: Number(totalLessLowered(order.total, refunds)) }), byHand } : said;
  }

  /** Issue #3952 — the gateway's payment of an order marked as paid by hand that nobody recorded as given back. */
  async openPaymentBesideTheMark(order: Pick<Order, 'id' | 'paymentStatus'>): Promise<string | null> {
    if (order.paymentStatus === 'refunded') return null;
    const payment = paymentBesideTheMark((await this.deps.facts.payments()?.listByOrderId(order.id)) ?? []);
    if (!payment) return null;
    return (await this.#extraPaymentReturnsOf(order.id)).some((row) => row.paymentId === payment.id) ? null : payment.id;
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

  async #returnsOf(orderId: string): Promise<ReturnType<typeof toOverpaymentReturn>[]> {
    return (await this.#returnRowsOf(orderId)).map(toOverpaymentReturn);
  }

  #extraPaymentReturnsOf(orderId: string): Promise<OrderExtraPaymentReturn[]> {
    return this.deps
      .emFactory()
      .find(OrderExtraPaymentReturn, { orderId, withdrawnAt: null }, { orderBy: { createdAt: 'asc', id: 'asc' } });
  }

  #returnRowsOf(orderId: string): Promise<OrderOverpaymentReturn[]> {
    return this.deps
      .emFactory()
      .find(OrderOverpaymentReturn, { orderId, withdrawnAt: null }, { orderBy: { createdAt: 'asc', id: 'asc' } });
  }
}

const toOverpaymentReturn = (row: OrderOverpaymentReturn): { id: string; amount: number; returnedOn: string } => ({
  id: row.id,
  amount: Number(row.amount),
  returnedOn: row.returnedOn,
});
