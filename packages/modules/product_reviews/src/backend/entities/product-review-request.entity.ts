import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type { ProductReviewRequestSkipReason, ProductReviewRequestStatus } from '@endora-commerce/contracts';
import { CustomerScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * One review-request e-mail of one order (`specs/215-product-reviews/data-model.md` §4).
 *
 * `@CustomerScoped` and always attributed: a request exists only for a signed-in buyer who had
 * agreed to it. The consent itself is not here but in `customer_accounts`' communication-consent
 * register, and is asked again when the e-mail is about to be sent.
 */
@CustomerScoped()
@Entity({ tableName: 'product_review_requests' })
export class ProductReviewRequest {
  [OptionalProps]?: 'id' | 'status' | 'skipReason' | 'sentAt' | 'sendingSince' | 'createdAt' | 'updatedAt';

  /** Also the e-mail's message id. */
  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /** Unique: an order asks once. */
  @Property({ type: 'uuid' })
  orderId!: string;

  /** Who placed the order. */
  @Property({ type: 'uuid' })
  customerAccountId!: string;

  @Property({ type: 'uuid' })
  organizationId!: string;

  @Property({ type: 'uuid' })
  salesChannelId!: string;

  @Property({ type: 'string', length: 16 })
  status: ProductReviewRequestStatus = 'scheduled';

  /** Set exactly while the request is `skipped` or `cancelled`. */
  @Property({ type: 'string', length: 32, nullable: true })
  skipReason: ProductReviewRequestSkipReason | null = null;

  @Property({ type: 'datetime' })
  dueAt!: Date;

  /** Set exactly while the request is `sent`. */
  @Property({ type: 'datetime', nullable: true })
  sentAt: Date | null = null;

  /** When a sweep took the request to send its e-mail; empty again once it is closed or given back. */
  @Property({ type: 'datetime', nullable: true })
  sendingSince: Date | null = null;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
