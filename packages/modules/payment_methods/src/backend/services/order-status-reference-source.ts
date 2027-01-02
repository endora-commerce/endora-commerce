import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderStatusReferenceHit, OrderStatusReferenceSource } from '@endora-commerce/contracts';
import { PaymentMethod } from '../entities/payment-method.entity.js';

const FIELDS = ['statusOnPending', 'statusOnSuccess', 'statusOnFailure'] as const;

/**
 * Issue #3976 — this module's answer to `orders`' question *"who moves orders
 * to this status?"*, contributed to `orderStatusReferenceRegistry` so that a
 * status a payment method names is not deleted from under it.
 *
 * Every method counts, an inactive one too: switching a method back on must
 * not bring back a status deleted while it was inactive. One hit per field
 * naming the status, so the refusal says which picker to change.
 */
export function paymentMethodOrderStatusReferences(emFactory: () => EntityManager): OrderStatusReferenceSource {
  return {
    async findReferences(statusCode: string): Promise<OrderStatusReferenceHit[]> {
      const rows = await emFactory().find(
        PaymentMethod,
        { $or: FIELDS.map((field) => ({ [field]: statusCode })) },
        { orderBy: { code: 'asc' } },
      );
      return rows.flatMap((row) =>
        FIELDS.filter((field) => row[field] === statusCode).map((field) => ({
          recordType: 'payment_method',
          id: row.id,
          code: row.code,
          name: { ...row.name },
          field,
        })),
      );
    },
  };
}
