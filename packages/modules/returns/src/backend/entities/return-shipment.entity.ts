import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * ReturnShipment — feature 046 (US6, R8).
 *
 * Tracks the inbound return shipment (customer → shop) or a replacement
 * shipment (shop → customer) against a case. Inbound shipments are not order
 * shipments, so they live in this module-owned table rather than `shipments`.
 *
 * Classified `@TransitivelyScoped('ReturnCase', 'returnCaseId')` (issue #2537):
 * a shipment has no tenant column and belongs to exactly one `@OrgScoped` case.
 * The classification attaches no query filter, so every request-driven read and
 * write loads the case through `ReturnShipmentService`'s scoped case read first
 * and keys shipments on that case's id.
 */
@TransitivelyScoped('ReturnCase', 'returnCaseId')
@Entity({ tableName: 'return_shipments' })
export class ReturnShipment {
  [OptionalProps]?:
    | 'id'
    | 'deliveryMethodId'
    | 'externalReference'
    | 'status'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  returnCaseId!: string;

  /** `inbound` (customer→shop) | `replacement` (shop→customer). */
  @Property({ type: 'string', length: 16 })
  direction!: 'inbound' | 'replacement';

  @Property({ type: 'uuid', nullable: true })
  deliveryMethodId?: string | null;

  @Property({ type: 'string', length: 128, nullable: true })
  externalReference?: string | null;

  /** `pending` | `received` | `failed`. */
  @Property({ type: 'string', length: 16 })
  status: 'pending' | 'received' | 'failed' = 'pending';

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
