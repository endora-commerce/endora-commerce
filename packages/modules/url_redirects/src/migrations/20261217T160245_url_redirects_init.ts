import { Migration } from '@mikro-orm/migrations';

/**
 * `url_redirects` init (`specs/213-url-redirects/data-model.md` §1–§5a): the seven tables of the
 * module, every one platform-global (research R-14).
 *
 * The sales channel is referenced by id only, with no foreign key, as `product_url_redirects`
 * does; an entity target is referenced through the address-source registry, never by a foreign key
 * into its owner's table (Principle I). The only foreign keys stay inside this module.
 *
 * **The natural key is unique through its hash** (data-model §1): a composite unique index over
 * a 2 048-character source and a 512-character query key would exceed PostgreSQL's btree tuple
 * limit. The service computes `natural_key_hash`; the `check` recomputes it here, so a row whose
 * hash disagrees with its columns cannot be written. The parts are joined with a newline
 * (`chr(10)`), not the NUL of the data model's first draft: PostgreSQL `text` cannot hold a NUL
 * character, and no part can hold a newline (sources are stored percent-encoded, channel ids are
 * uuids, language codes and match types are codes).
 *
 * **The source keeps its case** (owner ruling OD-2, 2026-12-17): `source_path` is normalised
 * without case folding, and the natural key and its check are computed on it as stored — no
 * `lower()` — so `/Foo` and `/foo` are two rules, which a case-sensitive channel needs.
 * `source_path_folded` is the same source case-folded, indexed, for the service's refusal of case
 * variants on a case-insensitive channel and the setting validator's listing of them.
 */
export class Migration20261217T160245UrlRedirectsInit extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "url_redirect_imports" (
        "id" uuid not null,
        "file_name" varchar(255) not null,
        "created_count" integer not null default 0,
        "updated_count" integer not null default 0,
        "deleted_count" integer not null default 0,
        "unchanged_count" integer not null default 0,
        "pre_state" jsonb null,
        "reverted_at" timestamptz null,
        "created_at" timestamptz not null,
        constraint "url_redirect_imports_pkey" primary key ("id")
      );
    `);

    this.addSql(`
      create table "url_redirect_rules" (
        "id" uuid not null,
        "sales_channel_id" uuid null,
        "language_code" varchar(16) null,
        "match_type" varchar(8) not null,
        "source_path" varchar(2048) not null,
        "source_path_folded" varchar(2048) not null,
        "source_query" jsonb null,
        "source_query_key" varchar(512) not null default '',
        "source_display" varchar(2048) not null,
        "query_handling" varchar(8) not null default 'ignore',
        "applies" varchar(16) not null default 'always',
        "status_code" smallint not null,
        "target_kind" varchar(8) not null,
        "target_path" varchar(2048) null,
        "target_url" varchar(2048) null,
        "target_entity_type" varchar(32) null,
        "target_entity_id" uuid null,
        "keep_remainder" boolean not null default false,
        "enabled" boolean not null default true,
        "origin" varchar(16) not null,
        "import_id" uuid null,
        "note" varchar(500) null,
        "hit_count" bigint not null default 0,
        "last_hit_at" timestamptz null,
        "natural_key_hash" char(64) not null,
        "version" integer not null default 1,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        constraint "url_redirect_rules_pkey" primary key ("id"),
        constraint "url_redirect_rules_natural_key_hash_unique" unique ("natural_key_hash"),
        constraint "url_redirect_rules_import_id_foreign" foreign key ("import_id")
          references "url_redirect_imports" ("id") on delete set null,
        constraint "url_redirect_rules_natural_key_hash_check" check (
          "natural_key_hash" = encode(sha256(convert_to(
            coalesce("sales_channel_id"::text, '*') || chr(10) ||
            coalesce("language_code", '') || chr(10) ||
            "match_type" || chr(10) ||
            "source_path" || chr(10) ||
            "source_query_key", 'UTF8')), 'hex')
        ),
        constraint "url_redirect_rules_match_type_check" check ("match_type" in ('exact', 'prefix', 'pattern')),
        constraint "url_redirect_rules_query_handling_check" check ("query_handling" in ('ignore', 'pass', 'match')),
        constraint "url_redirect_rules_applies_check" check ("applies" in ('always', 'if_not_found')),
        constraint "url_redirect_rules_status_code_check" check ("status_code" in (301, 302, 307, 308, 410)),
        constraint "url_redirect_rules_target_kind_check" check ("target_kind" in ('path', 'url', 'entity', 'none')),
        constraint "url_redirect_rules_origin_check" check ("origin" in ('manual', 'import', 'automatic', 'not_found_log')),
        constraint "url_redirect_rules_gone_check" check (("status_code" = 410) = ("target_kind" = 'none')),
        constraint "url_redirect_rules_target_columns_check" check (
          ("target_path" is not null) = ("target_kind" = 'path')
          and ("target_url" is not null) = ("target_kind" = 'url')
          and ("target_entity_type" is not null) = ("target_kind" = 'entity')
          and ("target_entity_id" is not null) = ("target_kind" = 'entity')
        ),
        constraint "url_redirect_rules_keep_remainder_check" check (not "keep_remainder" or "match_type" = 'prefix'),
        constraint "url_redirect_rules_source_query_check" check (
          ("source_query" is not null) = ("query_handling" = 'match')
          and ("query_handling" <> 'match' or "match_type" = 'exact')
          and (("source_query_key" <> '') = ("source_query" is not null))
        ),
        constraint "url_redirect_rules_automatic_check" check (
          "origin" <> 'automatic' or ("target_kind" = 'entity' and "language_code" is not null)
        )
      );
    `);
    this.addSql('create index "url_redirect_rules_sales_channel_id_index" on "url_redirect_rules" ("sales_channel_id");');
    this.addSql(
      'create index "url_redirect_rules_source_path_folded_index" on "url_redirect_rules" ("match_type", "source_path_folded");',
    );
    this.addSql(
      'create index "url_redirect_rules_target_entity_index" on "url_redirect_rules" ("target_entity_type", "target_entity_id");',
    );
    this.addSql('create index "url_redirect_rules_import_id_index" on "url_redirect_rules" ("import_id");');
    this.addSql('create index "url_redirect_rules_origin_index" on "url_redirect_rules" ("origin");');
    this.addSql('create index "url_redirect_rules_last_hit_at_index" on "url_redirect_rules" ("last_hit_at");');

    this.addSql(`
      create table "url_redirect_channel_states" (
        "sales_channel_id" uuid not null,
        "revision" bigint not null default 0,
        "public_hash" char(64) not null,
        "lazy_hash" char(64) not null,
        "compiled_at" timestamptz not null,
        "rule_count" integer not null default 0,
        "exact_count" integer not null default 0,
        "pattern_count" integer not null default 0,
        "prefix_count" integer not null default 0,
        "byte_size" integer not null default 0,
        "warnings" jsonb not null default '[]',
        constraint "url_redirect_channel_states_pkey" primary key ("sales_channel_id")
      );
    `);

    this.addSql(`
      create table "url_redirect_not_found_paths" (
        "id" uuid not null,
        "sales_channel_id" uuid not null,
        "path" varchar(512) not null,
        "truncated" boolean not null default false,
        "hits" bigint not null default 1,
        "first_seen_at" timestamptz not null,
        "last_seen_at" timestamptz not null,
        "dismissed_at" timestamptz null,
        "resolved_rule_id" uuid null,
        constraint "url_redirect_not_found_paths_pkey" primary key ("id"),
        constraint "url_redirect_not_found_paths_channel_path_unique" unique ("sales_channel_id", "path"),
        constraint "url_redirect_not_found_paths_resolved_rule_id_foreign" foreign key ("resolved_rule_id")
          references "url_redirect_rules" ("id") on delete set null
      );
    `);
    this.addSql(
      'create index "url_redirect_not_found_paths_eviction_index" on "url_redirect_not_found_paths" ("sales_channel_id", ("hits" = 1), "last_seen_at");',
    );

    this.addSql(`
      create table "url_redirect_test_runs" (
        "id" uuid not null,
        "sales_channel_id" uuid not null,
        "base_url" varchar(512) not null,
        "base_kind" varchar(12) not null,
        "status" varchar(12) not null,
        "total" integer not null default 0,
        "passed" integer not null default 0,
        "failed" integer not null default 0,
        "errored" integer not null default 0,
        "created_by_admin_user_id" uuid not null,
        "created_at" timestamptz not null,
        "finished_at" timestamptz null,
        "expires_at" timestamptz not null,
        constraint "url_redirect_test_runs_pkey" primary key ("id"),
        constraint "url_redirect_test_runs_base_kind_check" check ("base_kind" in ('own_origin', 'allow_listed')),
        constraint "url_redirect_test_runs_status_check" check ("status" in ('queued', 'running', 'completed', 'failed', 'cancelled'))
      );
    `);
    this.addSql(
      'create index "url_redirect_test_runs_admin_index" on "url_redirect_test_runs" ("created_by_admin_user_id", "created_at");',
    );
    this.addSql('create index "url_redirect_test_runs_expires_at_index" on "url_redirect_test_runs" ("expires_at");');

    this.addSql(`
      create table "url_redirect_test_results" (
        "run_id" uuid not null,
        "row_number" integer not null,
        "input_url" varchar(2048) not null,
        "expected_url" varchar(2048) null,
        "first_status" smallint null,
        "hops" smallint not null default 0,
        "final_url" varchar(2048) null,
        "final_status" smallint null,
        "outcome" varchar(24) not null,
        "error_code" varchar(64) null,
        "chain" jsonb not null default '[]',
        constraint "url_redirect_test_results_pkey" primary key ("run_id", "row_number"),
        constraint "url_redirect_test_results_run_id_foreign" foreign key ("run_id")
          references "url_redirect_test_runs" ("id") on delete cascade,
        constraint "url_redirect_test_results_outcome_check" check (
          "outcome" in ('pass', 'fail', 'loop', 'too_many_hops', 'left_allowed_hosts', 'restricted_not_checked', 'error')
        )
      );
    `);

    this.addSql(`
      create table "url_redirect_known_addresses" (
        "entity_type" varchar(32) not null,
        "entity_id" uuid not null,
        "sales_channel_id" uuid not null,
        "language_code" varchar(16) not null,
        "logical_path" varchar(2048) not null,
        "path_hash" char(64) not null,
        "observed_at" timestamptz not null,
        constraint "url_redirect_known_addresses_pkey" primary key ("entity_type", "entity_id", "sales_channel_id", "language_code")
      );
    `);
    this.addSql(
      'create index "url_redirect_known_addresses_path_index" on "url_redirect_known_addresses" ("sales_channel_id", "language_code", "path_hash");',
    );
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "url_redirect_known_addresses" cascade;');
    this.addSql('drop table if exists "url_redirect_test_results" cascade;');
    this.addSql('drop table if exists "url_redirect_test_runs" cascade;');
    this.addSql('drop table if exists "url_redirect_not_found_paths" cascade;');
    this.addSql('drop table if exists "url_redirect_channel_states" cascade;');
    this.addSql('drop table if exists "url_redirect_rules" cascade;');
    this.addSql('drop table if exists "url_redirect_imports" cascade;');
  }
}
