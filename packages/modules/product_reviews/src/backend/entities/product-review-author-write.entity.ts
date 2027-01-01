import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { CustomerScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * One write by an author — a submit, an edit or a delete — kept for the 24 hours the author's rate
 * limit looks back (`specs/215-product-reviews/data-model.md` §3a, FR-016).
 *
 * `@CustomerScoped` and **no** organisation column: the row is the person's, nobody but the limit
 * reads it, and an administrator scoped to organisations is refused the table, which is right. It is
 * written inside the author's own Command, so it needs no audit entry; the maintenance run deletes it
 * after its day and the erasure with the account.
 */
@CustomerScoped()
@Entity({ tableName: 'product_review_author_writes' })
export class ProductReviewAuthorWrite {
  [OptionalProps]?: 'id' | 'at';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  customerAccountId!: string;

  @Property({ type: 'string', length: 8 })
  action!: 'submit' | 'edit' | 'delete';

  @Property({ type: 'datetime' })
  at: Date = new Date();
}
