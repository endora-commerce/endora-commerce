import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type {
  ProductReviewRedactionReason,
  ProductReviewRejectionReason,
  ProductReviewSource,
  ProductReviewStatus,
  ProductReviewVerificationBasis,
} from '@endora-commerce/contracts';
import { CustomerScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * One review of one product (`specs/215-product-reviews/data-model.md` §1).
 *
 * ## Principle XI review (research R-3 — compliant)
 *
 * `@CustomerScoped` **with** an `organizationId` property, as `FormEntry` is: the column's presence
 * in the ORM metadata is what makes the guard's `allowed-set` arm **grant** (`organization_id IN
 * (…)`) rather than refuse the table. So a scoped administrator reads the reviews of the
 * organisations assigned to them, and never an authorless one, because that predicate cannot match
 * NULL. A signed-in customer's context restricts to their own account; an unrestricted
 * administrator and the system scope read everything. The public read of approved reviews crosses
 * tenants on purpose, in a named system scope and through a projection that holds neither id.
 *
 * **The attribution is an equivalence, not an implication**: `customer_account_id` and
 * `organization_id` are null together or set together (`product_reviews_attribution_chk`). Both are
 * stamped by the server from the session's customer, never from a request body. MikroORM applies no
 * filter to an INSERT, so the CHECK is the write's own refusal.
 *
 * An authorless review is not a "no-organisation scoping path": an imported or an anonymised review
 * has no customer at all, only system Commands write one, and no read path resolves "organisation =
 * null" for anybody but an unrestricted actor.
 *
 * The product, the channel, the order and the people are held by value: no key leaves the module.
 * `rating`, `title`, `body`, `displayName`, `internalNote`, `replyBody` and the attribution never
 * enter an audit state, a log line, a queue payload or an event.
 */
@CustomerScoped()
@Entity({ tableName: 'product_reviews' })
export class ProductReview {
  [OptionalProps]?:
    | 'id'
    | 'title'
    | 'body'
    | 'displayName'
    | 'status'
    | 'rejectionReason'
    | 'internalNote'
    | 'verified'
    | 'verificationBasis'
    | 'verifiedOrderId'
    | 'verifiedCheckedAt'
    | 'verifiedReturnsChecked'
    | 'authoredAt'
    | 'redactedAt'
    | 'redactedByAdminUserId'
    | 'redactionReason'
    | 'source'
    | 'externalSource'
    | 'externalId'
    | 'customerAccountId'
    | 'organizationId'
    | 'replyBody'
    | 'replyAdminUserId'
    | 'repliedAt'
    | 'replyUpdatedAt'
    | 'openReportCount'
    | 'moderatedByAdminUserId'
    | 'statusChangedAt'
    | 'pendingNotifiedAt'
    | 'createdAt'
    | 'updatedAt'
    | 'version';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /** The product, never a variant (research R-9). */
  @Property({ type: 'uuid' })
  productId!: string;

  /** The resolved request channel at writing; an imported review's own channel. */
  @Property({ type: 'uuid' })
  salesChannelId!: string;

  /** The content language, in the channel's spelling of the tag. */
  @Property({ type: 'string', length: 16 })
  language!: string;

  @Property({ type: 'smallint' })
  rating!: number;

  @Property({ type: 'string', length: 120, nullable: true })
  title: string | null = null;

  @Property({ type: 'text', nullable: true })
  body: string | null = null;

  /** Null only on an anonymised or a nameless imported review. */
  @Property({ type: 'string', length: 60, nullable: true })
  displayName: string | null = null;

  @Property({ type: 'string', length: 16 })
  status: ProductReviewStatus = 'pending';

  /** Set only while the review is rejected. */
  @Property({ type: 'string', length: 32, nullable: true })
  rejectionReason: ProductReviewRejectionReason | null = null;

  /** Operators only. Cleared by the maintenance run a year after a rejection (research R-30). */
  @Property({ type: 'text', nullable: true })
  internalNote: string | null = null;

  /** Exactly when {@link verificationBasis} is set. */
  @Property({ type: 'boolean' })
  verified: boolean = false;

  /** `order` on a storefront review only, `source` on an imported one only. */
  @Property({ type: 'string', length: 16, nullable: true })
  verificationBasis: ProductReviewVerificationBasis | null = null;

  /** The order that qualified. Cleared by the erasure, after which nothing re-evaluates the review. */
  @Property({ type: 'uuid', nullable: true })
  verifiedOrderId: string | null = null;

  /** The last evaluation; null on an imported review. */
  @Property({ type: 'datetime', nullable: true })
  verifiedCheckedAt: Date | null = null;

  /** False when the last evaluation could not read `returns`, which was absent. */
  @Property({ type: 'boolean' })
  verifiedReturnsChecked: boolean = true;

  /** The author's last write: the cut-off a purchase has to precede. */
  @Property({ type: 'datetime' })
  authoredAt: Date = new Date();

  /** An operator replaced the text. What it replaced is kept nowhere (research R-15). */
  @Property({ type: 'datetime', nullable: true })
  redactedAt: Date | null = null;

  @Property({ type: 'uuid', nullable: true })
  redactedByAdminUserId: string | null = null;

  @Property({ type: 'string', length: 32, nullable: true })
  redactionReason: ProductReviewRedactionReason | null = null;

  @Property({ type: 'string', length: 16 })
  source: ProductReviewSource = 'storefront';

  /** Import provenance, e.g. `magento2`; null exactly when {@link externalId} is. */
  @Property({ type: 'string', length: 64, nullable: true })
  externalSource: string | null = null;

  @Property({ type: 'string', length: 128, nullable: true })
  externalId: string | null = null;

  /** Server-stamped from the session (see the class comment). */
  @Property({ type: 'uuid', nullable: true })
  customerAccountId: string | null = null;

  /** The author's organisation at writing; null exactly when the account is. */
  @Property({ type: 'uuid', nullable: true })
  organizationId: string | null = null;

  /** The shop's public reply. */
  @Property({ type: 'text', nullable: true })
  replyBody: string | null = null;

  @Property({ type: 'uuid', nullable: true })
  replyAdminUserId: string | null = null;

  @Property({ type: 'datetime', nullable: true })
  repliedAt: Date | null = null;

  @Property({ type: 'datetime', nullable: true })
  replyUpdatedAt: Date | null = null;

  /** The review's `open` reports, kept in step by the Commands that change one. */
  @Property({ type: 'integer' })
  openReportCount: number = 0;

  @Property({ type: 'uuid', nullable: true })
  moderatedByAdminUserId: string | null = null;

  @Property({ type: 'datetime' })
  statusChangedAt: Date = new Date();

  /** The last pending-review notification sent for this review (FR-025). */
  @Property({ type: 'datetime', nullable: true })
  pendingNotifiedAt: Date | null = null;

  /** The original date on an imported review. */
  @Property({ type: 'datetime' })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();

  /** Optimistic concurrency for the author's edits and the operator's decisions. */
  @Property({ type: 'integer' })
  version: number = 1;
}
