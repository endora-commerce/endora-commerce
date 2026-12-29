import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { randomUUID } from 'crypto';
import { OrgScoped } from '@endora-commerce/platform/tenancy';

/**
 * Up to what net value of goods an Organization's carts need no approval
 * (`specs/225-cart-approval-limit/`). One row per Organization, held by the unique
 * index; no row is no limit. The last person to set it is on the row: a member of
 * the Organization, or an operator.
 */
@OrgScoped()
@Entity({ tableName: 'cart_approval_limits' })
export class CartApprovalLimit {
  [OptionalProps]?: 'id' | 'createdAt' | 'updatedAt' | 'setByCustomerAccountId' | 'setByAdminUserId';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Unique()
  organizationId!: string;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  amount!: string;

  @Property({ type: 'string', length: 3 })
  currency!: string;

  @Property({ type: 'uuid', nullable: true })
  setByCustomerAccountId?: string | null;

  @Property({ type: 'uuid', nullable: true })
  setByAdminUserId?: string | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
