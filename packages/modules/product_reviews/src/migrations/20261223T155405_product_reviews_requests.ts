import { Migration } from '@mikro-orm/migrations';

/**
 * `product_review_requests` — one review-request e-mail per order
 * (`specs/215-product-reviews/data-model.md` §4).
 *
 * The row is the claim and the idempotency key: the unique order keeps a second change of the same
 * order from asking twice, and the sweep takes due rows `for update skip locked`. No token and no
 * address are stored: both are read when the e-mail is sent.
 */
export class Migration20261223T155405ProductReviewsRequests extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "product_review_requests" (
        "id" uuid not null default gen_random_uuid(),
        "order_id" uuid not null,
        "customer_account_id" uuid not null,
        "organization_id" uuid not null,
        "sales_channel_id" uuid not null,
        "status" varchar(16) not null default 'scheduled',
        "skip_reason" varchar(32) null,
        "due_at" timestamptz not null,
        "sent_at" timestamptz null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        constraint "product_review_requests_pkey" primary key ("id"),
        constraint "product_review_requests_order_uq" unique ("order_id"),
        constraint "product_review_requests_status_chk"
          check ("status" in ('scheduled', 'sent', 'skipped', 'cancelled')),
        constraint "product_review_requests_skip_reason_chk"
          check ("skip_reason" in ('no_consent', 'order_cancelled', 'late', 'nothing_to_review', 'disabled', 'no_recipient', 'logged')),
        constraint "product_review_requests_skip_state_chk"
          check (("status" in ('skipped', 'cancelled')) = ("skip_reason" is not null)),
        constraint "product_review_requests_sent_chk"
          check (("status" = 'sent') = ("sent_at" is not null)),
        constraint "product_review_requests_organization_attribution_chk"
          check ("customer_account_id" is null or "organization_id" is not null)
      );
    `);
    // What the sweep reads: the due rows, oldest first.
    this.addSql(`
      create index "product_review_requests_due_idx"
        on "product_review_requests" ("status", "due_at") where "status" = 'scheduled';
    `);
    // An account's erasure.
    this.addSql(`create index "product_review_requests_customer_idx" on "product_review_requests" ("customer_account_id");`);
    // An Organization merge.
    this.addSql(`create index "product_review_requests_organization_idx" on "product_review_requests" ("organization_id");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "product_review_requests";`);
  }
}
