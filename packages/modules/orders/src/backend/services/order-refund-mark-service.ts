import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  moneySum,
  type OrderRefundMark,
  type PaymentReadPort,
  type ReturnRefundReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { makeOrderRefundMarkWithdrawCommand } from '../commands/order-refund-mark-withdraw.command.js';
import { refundedBesideTheMark } from '../domain/paid-by-hand-too.js';
import { refundIsRecorded, refundMarkOf } from '../domain/refund-mark.js';
import { Order } from '../entities/order.entity.js';
import { loadArrangedOrderLines } from './order-line-order.js';
import type { OrderAmountDueService } from './order-amount-due-service.js';
import type { OrderEventBus } from './order-service.js';
import { announcePaymentStatusChange } from './payment-status-announcement.js';

/** Two optional neighbours, asked per call: `null` while the module is off. */
export interface OrderRefundMarkFacts {
  readonly payments: () => Pick<PaymentReadPort, 'listByOrderId'> | null;
  readonly returns: () => Pick<ReturnRefundReadPort, 'listForOrder' | 'listReturnedQuantities'> | null;
}

/** The figures of an order's *refunded* mark, and its withdrawal (issue #2904). */
export class OrderRefundMarkService {
  constructor(
    private readonly deps: {
      readonly emFactory: () => EntityManager;
      readonly commandBus: Pick<CommandBus, 'run'>;
      readonly events: OrderEventBus;
      readonly facts: OrderRefundMarkFacts;
      /** Issue #3841 — the statuses that count as sent. The seeded pair when absent. */
      readonly sentStatuses?: () => Promise<ReadonlySet<string>>;
      readonly amountDue: Pick<OrderAmountDueService, 'of' | 'secondPayment'>;
    },
  ) {}

  async figures(orderId: string): Promise<OrderRefundMark> {
    const order = await this.#load(orderId);
    const returns = this.deps.facts.returns();
    const [payments, refunds, returned, { lines }, amountDue, secondPayment, sentStatuses] = await Promise.all([
      this.deps.facts.payments()?.listByOrderId(order.id) ?? [],
      returns?.listForOrder(order.id) ?? [],
      returns?.listReturnedQuantities(order.id) ?? [],
      loadArrangedOrderLines(this.deps.emFactory(), order.id),
      this.deps.amountDue.of(order),
      this.deps.amountDue.secondPayment(order),
      this.deps.sentStatuses?.(),
    ]);
    return refundMarkOf({
      ...(sentStatuses ? { sentStatuses } : {}),
      order: {
        currency: order.currency,
        total: order.total,
        status: order.status,
        paymentStatus: order.paymentStatus,
        paymentKind: order.paymentMethodSnapshot?.kind ?? null,
        sentAt: order.sentAt ?? null,
      },
      lines,
      payments,
      refunds,
      returned,
      overpaymentReturned: Number(moneySum([amountDue?.overpaymentReturned ?? 0, secondPayment?.returnedOutside ?? 0])),
    });
  }

  /** An order outside the caller's scope is the 404 a missing one is, before any lock is taken. */
  async withdraw(orderId: string): Promise<Order> {
    const visible = await this.#load(orderId);
    const { order, from } = await this.deps.commandBus.run(
      makeOrderRefundMarkWithdrawCommand(
        { refundIsRecorded: (id) => this.#refundIsRecorded(id) },
        visible.id,
      ),
    );
    announcePaymentStatusChange(this.deps.events, order, from);
    return order;
  }

  /** Issue #3952 — not when only the payment that arrived beside a mark by hand was refunded: whoever withdraws says that the other is here. */
  async #refundIsRecorded(orderId: string): Promise<boolean> {
    const payments = (await this.deps.facts.payments()?.listByOrderId(orderId)) ?? [];
    if (!refundIsRecorded(payments)) return false;
    return !refundedBesideTheMark(payments, (await this.deps.facts.returns()?.listForOrder(orderId)) ?? []);
  }

  async #load(orderId: string): Promise<Order> {
    const order = isUuidShape(orderId) ? await this.deps.emFactory().findOne(Order, { id: orderId }) : null;
    if (!order) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    return order;
  }
}
