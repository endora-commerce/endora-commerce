import { Migration } from '@mikro-orm/migrations';

/**
 * `filter_landing_pages` init (`specs/218-filter-landing-pages/data-model.md` §1 – §2): the landing
 * pages and their versions, one per language. Both tables are platform-global (research R-15).
 *
 * **No foreign key leaves the module** (Principle I): `sales_channel_id` and `category_id` are
 * ids of the kernel's and of `catalog`'s records, by id only, so the module stays detachable. The
 * one foreign key is the version's to its page, `on delete cascade`.
 *
 * The versions copy the page's channel and category — both immutable on the page — so the slug is
 * unique per (channel, category, language) by an index (FR-004, ruling OQ-1). Languages are stored
 * in the channel's spelling and compared case-insensitively, hence `lower("language_code")`.
 *
 * At most 4 attributes is a `check`; the 8-value cap is the service's and the request schema's.
 */
export class Migration20261222T151149FilterLandingPagesInit extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "filter_landing_pages" (
        "id" uuid not null,
        "sales_channel_id" uuid not null,
        "category_id" uuid not null,
        "code" varchar(64) not null,
        "filters" jsonb not null,
        "filter_signature" varchar(1024) not null,
        "is_active" boolean not null default true,
        "position" integer not null default 0,
        "version" integer not null,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        constraint "filter_landing_pages_pkey" primary key ("id"),
        constraint "filter_landing_pages_filters_check"
          check (jsonb_typeof("filters") = 'array' and jsonb_array_length("filters") between 1 and 4)
      );
    `);
    this.addSql(`create unique index "filter_landing_pages_channel_code_unique" on "filter_landing_pages" ("sales_channel_id", "code");`);
    this.addSql(
      `create unique index "filter_landing_pages_channel_category_signature_unique" on "filter_landing_pages" ("sales_channel_id", "category_id", "filter_signature");`,
    );
    this.addSql(
      `create index "filter_landing_pages_channel_category_active_index" on "filter_landing_pages" ("sales_channel_id", "category_id", "is_active");`,
    );

    this.addSql(`
      create table "filter_landing_page_languages" (
        "id" uuid not null,
        "filter_landing_page_id" uuid not null,
        "sales_channel_id" uuid not null,
        "category_id" uuid not null,
        "language_code" varchar(16) not null,
        "slug" varchar(160) not null,
        "title" varchar(160) not null,
        "meta_description" varchar(400) null,
        "heading" varchar(255) not null,
        "intro_content" jsonb null,
        "footer_content" jsonb null,
        "content_changed_at" timestamptz not null,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        constraint "filter_landing_page_languages_pkey" primary key ("id"),
        constraint "filter_landing_page_languages_page_foreign"
          foreign key ("filter_landing_page_id") references "filter_landing_pages" ("id") on delete cascade
      );
    `);
    this.addSql(
      `create unique index "filter_landing_page_languages_page_language_unique" on "filter_landing_page_languages" ("filter_landing_page_id", lower("language_code"));`,
    );
    this.addSql(
      `create unique index "filter_landing_page_languages_slug_unique" on "filter_landing_page_languages" ("sales_channel_id", "category_id", lower("language_code"), "slug");`,
    );
    this.addSql(
      `create index "filter_landing_page_languages_resolve_index" on "filter_landing_page_languages" ("sales_channel_id", lower("language_code"), "slug");`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "filter_landing_page_languages";`);
    this.addSql(`drop table if exists "filter_landing_pages";`);
  }
}
