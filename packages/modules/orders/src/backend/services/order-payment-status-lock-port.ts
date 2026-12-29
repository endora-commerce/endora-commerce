import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { isUuidShape } from '@endora-commerce/contracts';
import { Order } from '../entities/order.entity.js';
import type { OrderPaymentStatusLockPort } from '../../ports/index.js';
import { paymentIsRecorded } from './order-return-context.js';

/** `orderPaymentStatusLockPort` (issue #3757): the refreshed, locked row, as settlement reads it. */
export class OrderPaymentStatusLockService implements OrderPaymentStatusLockPort {
  async lockPaymentRecorded(em: EntityManager, orderId: string): Promise<boolean | null> {
    if (!isUuidShape(orderId)) return null;
    const order = await em.findOne(Order, { id: orderId }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
    return order ? paymentIsRecorded(order.paymentStatus) : null;
  }
}
