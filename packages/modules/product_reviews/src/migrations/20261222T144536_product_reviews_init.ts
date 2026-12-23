import { Migration } from '@mikro-orm/migrations';

/**
 * `product_reviews` — the module's own schema (`specs/215-product-reviews/data-model.md` §§1–3a).
 *
 * Four tables: the reviews, the abuse reports about them, the rating summaries counted from the
 * approved ones, and the log of author writes the rate limit reads.
 *
 * **No foreign key leaves the module.** The product, the channel, the order, the customer account,
 * the organisation and the administrators are held by value, so the module stays removable and
 * catalogue or order maintenance never cascades into a review. Inside it, a review takes its reports
 * with it.
 *
 * `product_reviews_attribution_chk` is an **equivalence** — account and organisation are null
 * together or set together (research R-3): MikroORM applies no filter to an INSERT, so this is the
 * write's only refusal of a half-attributed review.
 *
 * A CHECK refuses only `false`, never null. The one rule that compares a nullable column to a value
 * and has to refuse its absence — a verifying order needs basis `order` — is therefore written with
 * `is not distinct from`.
 */
export class Migration20261222T144536ProductReviewsInit extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "product_reviews" (
        "id" uuid not null default gen_random_uuid(),
        "product_id" uuid not null,
        "sales_channel_id" uuid not null,
        "language" varchar(16) not null,
        "rating" smallint not null,
        "title" varchar(120) null,
        "body" text null,
        "display_name" varchar(60) null,
        "status" varchar(16) not null,
        "rejection_reason" varchar(32) null,
        "internal_note" text null,
        "verified" boolean not null default false,
        "verification_basis" varchar(16) null,
        "verified_order_id" uuid null,
        "verified_checked_at" timestamptz null,
        "verified_returns_checked" boolean not null default true,
        "authored_at" timestamptz not null default now(),
        "redacted_at" timestamptz null,
        "redacted_by_admin_user_id" uuid null,
        "redaction_reason" varchar(32) null,
        "source" varchar(16) not null,
        "external_source" varchar(64) null,
        "external_id" varchar(128) null,
        "customer_account_id" uuid null,
        "organization_id" uuid null,
        "reply_body" text null,
        "reply_admin_user_id" uuid null,
        "replied_at" timestamptz null,
        "reply_updated_at" timestamptz null,
        "open_report_count" integer not null default 0,
        "moderated_by_admin_user_id" uuid null,
        "status_changed_at" timestamptz not null default now(),
        "pending_notified_at" timestamptz null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "version" integer not null default 1,
        constraint "product_reviews_pkey" primary key ("id"),
        constraint "product_reviews_rating_chk" check ("rating" between 1 and 5),
        constraint "product_reviews_body_chk" check (char_length("body") <= 5000),
        constraint "product_reviews_internal_note_chk" check (char_length("internal_note") <= 1000),
        constraint "product_reviews_reply_body_chk" check (char_length("reply_body") <= 2000),
        constraint "product_reviews_status_chk" check ("status" in ('pending', 'approved', 'rejected')),
        constraint "product_reviews_source_chk" check ("source" in ('storefront', 'import')),
        constraint "product_reviews_rejection_reason_chk" check (
          "rejection_reason" in ('spam', 'offensive', 'off_topic', 'personal_data', 'not_a_product_review', 'other')
        ),
        constraint "product_reviews_rejection_state_chk" check ("rejection_reason" is null or "status" = 'rejected'),
        constraint "product_reviews_attribution_chk" check (("customer_account_id" is null) = ("organization_id" is null)),
        constraint "product_reviews_external_chk" check (("external_source" is null) = ("external_id" is null)),
        constraint "product_reviews_reply_chk" check (("reply_body" is null) = ("replied_at" is null)),
        constraint "product_reviews_verified_chk" check ("verified" = ("verification_basis" is not null)),
        constraint "product_reviews_verification_basis_chk" check ("verification_basis" in ('order', 'source')),
        constraint "product_reviews_basis_source_chk" check (
          ("verification_basis" <> 'source' or "source" = 'import')
          and ("verification_basis" <> 'order' or "source" = 'storefront')
        ),
        constraint "product_reviews_verified_order_chk" check (
          "verified_order_id" is null or "verification_basis" is not distinct from 'order'
        ),
        constraint "product_reviews_redaction_reason_chk" check (
          "redaction_reason" in ('personal_data', 'offensive', 'other')
        ),
        constraint "product_reviews_redaction_chk" check (
          ("redacted_at" is null) = ("redacted_by_admin_user_id" is null)
          and ("redacted_at" is null) = ("redaction_reason" is null)
        ),
        constraint "product_reviews_open_report_count_chk" check ("open_report_count" >= 0)
      );
    `);
    // The product page's read.
    this.addSql(
      `create index "product_reviews_public_idx" on "product_reviews" ("product_id", "status", "sales_channel_id", "language", "created_at" desc);`,
    );
    this.addSql(`create index "product_reviews_queue_idx" on "product_reviews" ("status", "status_changed_at");`);
    // One review per customer and product (FR-014). Authorless reviews are outside it.
    this.addSql(
      `create unique index "product_reviews_author_product_uq" on "product_reviews" ("customer_account_id", "product_id") where "customer_account_id" is not null;`,
    );
    this.addSql(
      `create index "product_reviews_author_idx" on "product_reviews" ("customer_account_id", "created_at");`,
    );
    this.addSql(`create index "product_reviews_organization_idx" on "product_reviews" ("organization_id");`);
    // A repeated import finds the review it already wrote (FR-053).
    this.addSql(
      `create unique index "product_reviews_external_uq" on "product_reviews" ("external_source", "external_id") where "external_id" is not null;`,
    );
    this.addSql(
      `create index "product_reviews_reported_idx" on "product_reviews" ("open_report_count") where "open_report_count" > 0;`,
    );
    // Re-verification: by the order that changed, and the maintenance run's bounded pass (R-5a).
    this.addSql(
      `create index "product_reviews_verified_order_idx" on "product_reviews" ("verified_order_id") where "verified_order_id" is not null;`,
    );
    this.addSql(
      `create index "product_reviews_recheck_idx" on "product_reviews" ("verified_checked_at") where "verification_basis" = 'order';`,
    );

    this.addSql(`
      create table "product_review_reports" (
        "id" uuid not null default gen_random_uuid(),
        "product_review_id" uuid not null,
        "customer_account_id" uuid not null,
        "organization_id" uuid not null,
        "reason" varchar(32) not null,
        "status" varchar(16) not null default 'open',
        "resolved_by_admin_user_id" uuid null,
        "resolved_at" timestamptz null,
        "created_at" timestamptz not null default now(),
        constraint "product_review_reports_pkey" primary key ("id"),
        constraint "product_review_reports_reason_chk" check (
          "reason" in ('spam', 'offensive', 'off_topic', 'personal_data', 'other')
        ),
        constraint "product_review_reports_status_chk" check ("status" in ('open', 'dismissed', 'closed')),
        constraint "product_review_reports_resolved_chk" check (("status" = 'open') = ("resolved_at" is null)),
        constraint "product_review_reports_product_review_id_foreign" foreign key ("product_review_id")
          references "product_reviews" ("id") on delete cascade
      );
    `);
    this.addSql(
      `create unique index "product_review_reports_reporter_uq" on "product_review_reports" ("product_review_id", "customer_account_id");`,
    );
    this.addSql(
      `create index "product_review_reports_review_status_idx" on "product_review_reports" ("product_review_id", "status");`,
    );
    // The guard's predicates, the merge and the account's erasure.
    this.addSql(
      `create index "product_review_reports_organization_idx" on "product_review_reports" ("organization_id");`,
    );
    this.addSql(
      `create index "product_review_reports_reporter_idx" on "product_review_reports" ("customer_account_id");`,
    );

    this.addSql(`
      create table "product_review_rating_summaries" (
        "product_id" uuid not null,
        "sales_channel_id" uuid not null,
        "language" varchar(16) not null,
        "review_count" integer not null,
        "text_review_count" integer not null,
        "rating_sum" integer not null,
        "count_1" integer not null,
        "count_2" integer not null,
        "count_3" integer not null,
        "count_4" integer not null,
        "count_5" integer not null,
        "verified_count" integer not null,
        "unverified_storefront_count" integer not null,
        "updated_at" timestamptz not null default now(),
        constraint "product_review_rating_summaries_pkey" primary key ("product_id", "sales_channel_id", "language"),
        constraint "product_review_rating_summaries_review_count_chk" check ("review_count" > 0),
        constraint "product_review_rating_summaries_distribution_chk" check (
          "count_1" + "count_2" + "count_3" + "count_4" + "count_5" = "review_count"
        )
      );
    `);
    // The listing's batch read.
    this.addSql(
      `create index "product_review_rating_summaries_channel_idx" on "product_review_rating_summaries" ("sales_channel_id", "product_id");`,
    );

    this.addSql(`
      create table "product_review_author_writes" (
        "id" uuid not null default gen_random_uuid(),
        "customer_account_id" uuid not null,
        "action" varchar(8) not null,
        "at" timestamptz not null default now(),
        constraint "product_review_author_writes_pkey" primary key ("id"),
        constraint "product_review_author_writes_action_chk" check ("action" in ('submit', 'edit', 'delete'))
      );
    `);
    this.addSql(
      `create index "product_review_author_writes_author_idx" on "product_review_author_writes" ("customer_account_id", "at");`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "product_review_author_writes";`);
    this.addSql(`drop table if exists "product_review_rating_summaries";`);
    this.addSql(`drop table if exists "product_review_reports";`);
    this.addSql(`drop table if exists "product_reviews";`);
  }
}
