import { Migration } from '@mikro-orm/migrations';

/**
 * Spec 217 — a sitemap index per sales channel (`specs/217-sitemap-index/data-model.md`).
 *
 * - `sitemap_channel_state`: which generation a channel serves, what is requested of the builder,
 *   and the fencing token of the one allowed to write. Requests are columns, so none is lost with a
 *   queue job.
 * - `sitemap_channel_host_check`: the host storefronts reported on sitemap requests. Its own table,
 *   because serving writes it and must never wait for a build.
 * - `sitemap_file`: one row per file of a generation. `type` has no list of allowed values: the
 *   modules that register a source decide which types exist (FR-081).
 *
 * `sitemap_cache` is dropped: derived data, replaced by the first build. `down()` restores it empty.
 *
 * `sales_channels` is a kernel table, migrated before every module.
 */
export class Migration20261222T144943SeoSitemapIndex extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "sitemap_channel_state" (
        "sales_channel_id" uuid not null references "sales_channels"("id") on delete cascade,
        "served_generation" int null,
        "retired_generation" int null,
        "retired_until" timestamptz null,
        "building_generation" int null,
        "generation_seq" int not null default 0,
        "build_token" uuid null,
        "pass_started_at" timestamptz null,
        "status" varchar(16) not null default 'idle',
        "generation_requested_at" timestamptz null,
        "refresh_requested_at" timestamptz null,
        "last_reconciled_at" timestamptz null,
        "last_built_at" timestamptz null,
        "last_failed_at" timestamptz null,
        "last_error" text null,
        "last_failure_code" varchar(24) null,
        "last_failure_type" varchar(24) null,
        "last_failure_module" varchar(64) null,
        "origin" text null,
        "origin_source" varchar(16) null,
        "scope_signature" char(64) null,
        "updated_at" timestamptz not null default now(),
        constraint "sitemap_channel_state_pkey" primary key ("sales_channel_id"),
        constraint "sitemap_channel_state_status_check" check ("status" in ('idle', 'queued', 'building', 'failed'))
      );
    `);
    this.addSql(`
      create table "sitemap_channel_host_check" (
        "sales_channel_id" uuid not null references "sitemap_channel_state"("sales_channel_id") on delete cascade,
        "mismatch_host" varchar(253) null,
        "mismatch_at" timestamptz null,
        "match_at" timestamptz null,
        constraint "sitemap_channel_host_check_pkey" primary key ("sales_channel_id")
      );
    `);
    this.addSql(`
      create table "sitemap_file" (
        "id" uuid not null,
        "sales_channel_id" uuid not null references "sitemap_channel_state"("sales_channel_id") on delete cascade,
        "generation" int not null,
        "type" varchar(24) not null,
        "contributor_module_id" varchar(64) not null,
        "part" int not null,
        "first_key" text not null,
        "url_count" int not null,
        "byte_size" int not null,
        "content_hash" char(64) not null,
        "content_changed_at" timestamptz not null,
        "rendered_at" timestamptz not null,
        "payload" text not null,
        constraint "sitemap_file_pkey" primary key ("id"),
        constraint "sitemap_file_part_unique" unique ("sales_channel_id", "generation", "type", "part"),
        constraint "sitemap_file_type_check" check ("type" ~ '^[a-z][a-z0-9]{1,23}$' and "type" <> 'pages'),
        constraint "sitemap_file_part_check" check ("part" >= 1),
        constraint "sitemap_file_url_count_check" check ("url_count" between 0 and 50000),
        constraint "sitemap_file_byte_size_check" check ("byte_size" between 0 and 52428800)
      );
    `);
    this.addSql(`
      create index "sitemap_file_first_key_idx"
        on "sitemap_file" ("sales_channel_id", "generation", "type", "first_key");
    `);
    this.addSql(`drop table if exists "sitemap_cache";`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "sitemap_file";`);
    this.addSql(`drop table if exists "sitemap_channel_host_check";`);
    this.addSql(`drop table if exists "sitemap_channel_state";`);
    this.addSql(`
      create table "sitemap_cache" (
        "key" varchar(32) not null,
        "payload" text not null,
        "url_count" int not null default 0,
        "byte_size" int not null default 0,
        "generated_at" timestamptz not null,
        constraint "sitemap_cache_pkey" primary key ("key")
      );
    `);
  }
}
