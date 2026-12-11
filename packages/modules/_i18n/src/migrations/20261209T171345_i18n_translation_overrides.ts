import { Migration } from '@mikro-orm/migrations';

/**
 * Operator-editable module translations — spec 206, WP-2 (`data-model.md`).
 *
 * One platform-global table, `translation_overrides`: an operator's wording of
 * one key in one language, at instance scope (`sales_channel_id` null) or for
 * one sales channel. A plural group is one row whose `forms` holds every CLDR
 * category; a message is `{ "other": "…" }`.
 *
 *   - the identity `(surface, namespace, key, language, sales_channel_id)` is
 *     unique **nulls not distinct**, so there is at most one instance row per
 *     key and language. PostgreSQL ≥ 15; every compose file and CI image runs
 *     16, so no pair of partial indexes;
 *   - `(surface, language, sales_channel_id)` serves the snapshot and the
 *     channel-delta builds, which read one language (and one channel) at a time;
 *   - `translation_overrides_revision_seq` is bumped by every committed
 *     override Command; its value is the override revision in the admin
 *     bundle's ETag.
 *
 * `sales_channel_id` is a reference to a platform-global record, checked on
 * write through the sales-channels port — no cross-module foreign key.
 */
export class Migration20261209T171345I18nTranslationOverrides extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create sequence if not exists "translation_overrides_revision_seq" as bigint;`);

    this.addSql(`
      create table if not exists "translation_overrides" (
        "id" uuid not null,
        "surface" varchar(16) not null,
        "namespace" varchar(64) not null,
        "key" varchar(255) not null,
        "language" varchar(12) not null,
        "sales_channel_id" uuid null,
        "shape" varchar(8) not null,
        "forms" jsonb not null,
        "base_hash" char(64) not null,
        "status" varchar(16) not null default 'current',
        "revision" integer not null default 1,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "updated_by" uuid null,
        constraint "translation_overrides_pkey" primary key ("id"),
        constraint "translation_overrides_surface_check" check ("surface" in ('platform', 'storefront')),
        constraint "translation_overrides_shape_check" check ("shape" in ('message', 'plural')),
        constraint "translation_overrides_status_check"
          check ("status" in ('current', 'base_changed', 'incompatible', 'orphaned')),
        constraint "translation_overrides_revision_check" check ("revision" >= 1)
      );
    `);

    this.addSql(
      `create unique index if not exists "translation_overrides_identity_unique" on "translation_overrides" ` +
        `("surface", "namespace", "key", "language", "sales_channel_id") nulls not distinct;`,
    );
    this.addSql(
      `create index if not exists "idx_translation_overrides_surface_language_channel" on "translation_overrides" ` +
        `("surface", "language", "sales_channel_id");`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "translation_overrides";`);
    this.addSql(`drop sequence if exists "translation_overrides_revision_seq";`);
  }
}
