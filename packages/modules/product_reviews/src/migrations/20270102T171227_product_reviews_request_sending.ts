import { Migration } from '@mikro-orm/migrations';

/**
 * `product_review_requests.sending_since` — when a sweep took the request to send its e-mail
 * (`specs/215-product-reviews/data-model.md` §4). Committed before the e-mail goes out, so that no other
 * sweep sends it too, and a later write that fails does not have it sent again.
 */
export class Migration20270102T171227ProductReviewsRequestSending extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "product_review_requests" add column "sending_since" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "product_review_requests" drop column "sending_since";`);
  }
}
