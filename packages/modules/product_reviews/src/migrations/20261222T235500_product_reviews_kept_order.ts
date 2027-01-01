import { Migration } from '@mikro-orm/migrations';

/**
 * A storefront review whose *Verified purchase* badge was removed keeps the id of the order that had
 * earned it (`specs/215-product-reviews/` FR-019, research R-5a): a settlement may restore the badge for
 * that order and for no other. The id is never shown, an author's edit replaces it and the erasure of the
 * account clears it.
 *
 * The first migration allowed the id only beside the badge. The new rule still refuses it on an
 * imported review, which never had an order here.
 */
export class Migration20261222T235500ProductReviewsKeptOrder extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "product_reviews" drop constraint "product_reviews_verified_order_chk";`);
    this.addSql(`
      alter table "product_reviews" add constraint "product_reviews_verified_order_chk"
        check ("verified_order_id" is null or "source" = 'storefront');
    `);
  }

  override async down(): Promise<void> {
    // The former rule holds no order without a badge.
    this.addSql(`update "product_reviews" set "verified_order_id" = null where "verification_basis" is distinct from 'order';`);
    this.addSql(`alter table "product_reviews" drop constraint "product_reviews_verified_order_chk";`);
    this.addSql(`
      alter table "product_reviews" add constraint "product_reviews_verified_order_chk"
        check ("verified_order_id" is null or "verification_basis" is not distinct from 'order');
    `);
  }
}
