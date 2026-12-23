import { describe, expect, expectTypeOf, it } from 'vitest';
import type { PaymentStatus } from './common.js';
import {
  ORDER_PAYMENT_STATUS_CHANGED_EVENT,
  OrderPaymentStatusChangedEventV1Schema,
  type OrderCustomerContext,
  type OrderPaymentStatusChangedEventV1,
  type OrderProductPurchase,
  type OrderReadPort,
} from './orders.js';

/**
 * `specs/215-product-reviews/` T036 and T036d (contracts/ports-and-events.md §1, §1d) — the two
 * additions `orders` publishes for the verified-purchase badge: a read of the orders of a product a
 * customer may read, and the announcement of an operator's payment-status change.
 */
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('OrderReadPort.listPurchasesOfProductForCustomer (215 T036)', () => {
  it('takes the customer, the product and a bounded cut-off, and answers candidate orders', () => {
    expectTypeOf<OrderReadPort['listPurchasesOfProductForCustomer']>().toEqualTypeOf<
      (
        customer: Pick<OrderCustomerContext, 'customerAccountId' | 'organizationId'>,
        productId: string,
        options: { placedAtOrBefore: Date; limit: number; includeRefunded?: boolean; orderId?: string },
      ) => Promise<OrderProductPurchase[]>
    >();
  });

  it('answers each candidate with its lines of the product', () => {
    expectTypeOf<OrderProductPurchase>().toEqualTypeOf<{
      orderId: string;
      placedAt: Date;
      refunded: boolean;
      lines: Array<{ orderItemId: string; quantity: number }>;
    }>();
  });
});

describe('order.payment_status_changed.v1 (215 T036d)', () => {
  const event = {
    eventId: U(1),
    occurredAt: '2026-12-22T10:00:00.000Z',
    orderId: U(2),
    organizationId: U(3),
    salesChannelId: U(4),
    from: 'awaiting_payment',
    to: 'paid',
    actor: 'admin',
  };

  it('names the event', () => {
    expect(ORDER_PAYMENT_STATUS_CHANGED_EVENT).toBe('order.payment_status_changed.v1');
  });

  it('carries ids, both payment statuses and the actor kind, and nothing else', () => {
    expect(OrderPaymentStatusChangedEventV1Schema.parse(event)).toEqual(event);
    expect(OrderPaymentStatusChangedEventV1Schema.parse({ ...event, from: 'paid', to: 'refunded', actor: 'system' }).to).toBe(
      'refunded',
    );
    expect(OrderPaymentStatusChangedEventV1Schema.safeParse({ ...event, to: 'shipped' }).success).toBe(false);
    expect(OrderPaymentStatusChangedEventV1Schema.safeParse({ ...event, actor: 'customer' }).success).toBe(false);
    expect(OrderPaymentStatusChangedEventV1Schema.safeParse({ ...event, actorId: U(9) }).success).toBe(false);
  });

  it('types both statuses with the existing PaymentStatus', () => {
    expectTypeOf<OrderPaymentStatusChangedEventV1['from']>().toEqualTypeOf<PaymentStatus>();
    expectTypeOf<OrderPaymentStatusChangedEventV1['to']>().toEqualTypeOf<PaymentStatus>();
    expectTypeOf<OrderPaymentStatusChangedEventV1['actor']>().toEqualTypeOf<'admin' | 'system'>();
  });
});
