import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type { ProductReviewReportReason, ProductReviewReportStatus } from '@endora-commerce/contracts';
import { CustomerScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * One shopper's abuse report of one review (`specs/215-product-reviews/data-model.md` §2).
 *
 * `@CustomerScoped` with an `organizationId`, for the reasons `ProductReview` states, and always
 * attributed: a report needs a signed-in shopper. The account and the organisation are the
 * **reporter's**, not the review author's. A review takes its reports with it when it is deleted.
 */
@CustomerScoped()
@Entity({ tableName: 'product_review_reports' })
export class ProductReviewReport {
  [OptionalProps]?: 'id' | 'status' | 'resolvedByAdminUserId' | 'resolvedAt' | 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  productReviewId!: string;

  @Property({ type: 'uuid' })
  customerAccountId!: string;

  @Property({ type: 'uuid' })
  organizationId!: string;

  @Property({ type: 'string', length: 32 })
  reason!: ProductReviewReportReason;

  @Property({ type: 'string', length: 16 })
  status: ProductReviewReportStatus = 'open';

  @Property({ type: 'uuid', nullable: true })
  resolvedByAdminUserId: string | null = null;

  /** Null exactly while the report is open. */
  @Property({ type: 'datetime', nullable: true })
  resolvedAt: Date | null = null;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();
}
