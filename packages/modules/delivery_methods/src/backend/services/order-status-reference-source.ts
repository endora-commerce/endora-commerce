import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderStatusReferenceHit, OrderStatusReferenceSource } from '@endora-commerce/contracts';
import { DeliveryMethod } from '../entities/delivery-method.entity.js';

const FIELDS = ['statusOnSuccess', 'statusOnFailure'] as const;

/**
 * Issue #3976 — this module's answer to `orders`' question *"who moves orders
 * to this status?"*, contributed to `orderStatusReferenceRegistry` so that a
 * status a delivery method names is not deleted from under it.
 *
 * Every method counts, an inactive one too: switching a method back on must
 * not bring back a status deleted while it was inactive. One hit per field
 * naming the status, so the refusal says which picker to change.
 */
export function deliveryMethodOrderStatusReferences(emFactory: () => EntityManager): OrderStatusReferenceSource {
  return {
    async findReferences(statusCode: string): Promise<OrderStatusReferenceHit[]> {
      const rows = await emFactory().find(
        DeliveryMethod,
        { $or: FIELDS.map((field) => ({ [field]: statusCode })) },
        { orderBy: { code: 'asc' } },
      );
      return rows.flatMap((row) =>
        FIELDS.filter((field) => row[field] === statusCode).map((field) => ({
          recordType: 'delivery_method',
          id: row.id,
          code: row.code,
          name: { ...row.name },
          field,
        })),
      );
    },
  };
}
