import { PrimaryKeyProp } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/**
 * The approved reviews of one product on one channel in one language, counted
 * (`specs/215-product-reviews/data-model.md` §3, research R-10).
 *
 * `@GlobalEntity`: a derived count with no person and no tenant behind it. Only
 * `RatingSummaryService` writes it, by recounting the reviews; a row that would count zero is
 * deleted, so a product without approved reviews has no row.
 */
@GlobalEntity()
@Entity({ tableName: 'product_review_rating_summaries' })
export class ProductReviewRatingSummary {
  [PrimaryKeyProp]?: ['productId', 'salesChannelId', 'language'];

  @PrimaryKey({ type: 'uuid' })
  productId!: string;

  @PrimaryKey({ type: 'uuid' })
  salesChannelId!: string;

  @PrimaryKey({ type: 'string', length: 16 })
  language!: string;

  /** Every approved review. */
  @Property({ type: 'integer' })
  reviewCount!: number;

  /** The approved reviews with a title or a body. */
  @Property({ type: 'integer' })
  textReviewCount!: number;

  @Property({ type: 'integer' })
  ratingSum!: number;

  @Property({ type: 'integer', fieldName: 'count_1' })
  count1!: number;

  @Property({ type: 'integer', fieldName: 'count_2' })
  count2!: number;

  @Property({ type: 'integer', fieldName: 'count_3' })
  count3!: number;

  @Property({ type: 'integer', fieldName: 'count_4' })
  count4!: number;

  @Property({ type: 'integer', fieldName: 'count_5' })
  count5!: number;

  @Property({ type: 'integer' })
  verifiedCount!: number;

  /**
   * The approved storefront reviews without a verification basis, never an imported one. Read to
   * decide which verification statement the page owes (research R-27); never exposed.
   */
  @Property({ type: 'integer' })
  unverifiedStorefrontCount!: number;

  @Property({ type: 'datetime' })
  updatedAt!: Date;
}
