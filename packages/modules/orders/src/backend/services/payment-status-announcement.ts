import { randomUUID } from 'node:crypto';
import { ORDER_PAYMENT_STATUS_CHANGED_EVENT, type PaymentStatus } from '@endora-commerce/contracts';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import type { Order } from '../entities/order.entity.js';
import type { OrderEventBus } from './order-service.js';

/**
 * `specs/215-product-reviews/` §1d (review S3) — an operator's change of the
 * payment status, announced once its Command has returned: a Command has no
 * after-commit step of its own, so a refused or rolled-back change, which makes
 * `run` throw, announces nothing. A request that moved nothing announces nothing
 * either. Ids, both statuses and the kind of the ambient actor — never the
 * actor's id.
 */
export function announcePaymentStatusChange(events: OrderEventBus, order: Order, from: PaymentStatus): void {
  if (from === order.paymentStatus) return;
  events.emit(ORDER_PAYMENT_STATUS_CHANGED_EVENT, {
    eventId: randomUUID(),
    occurredAt: new Date().toISOString(),
    orderId: order.id,
    organizationId: order.organizationId,
    salesChannelId: order.salesChannelId,
    from,
    to: order.paymentStatus,
    actor: getTenantContext()?.actor.kind === 'admin' ? 'admin' : 'system',
  });
}
