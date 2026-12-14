import { Migration } from '@mikro-orm/migrations';

/**
 * The storefront key catalogue's stored copy — spec 206, WP-7 (`data-model.md`
 * § `translation_catalogue_snapshots`, research R7.2).
 *
 * `_i18n` pulls the running storefront's catalogue and keeps it here, one row
 * per translation language, so the translations editor, the stale-override
 * report and validation keep working while the storefront is unreachable.
 * `hash` is the storefront's content hash, sent back as `If-None-Match`.
 * Platform-global: instance configuration, no organization axis.
 */
export class Migration20261210T083701I18nTranslationCatalogueSnapshots extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "translation_catalogue_snapshots" (
        "surface" varchar(16) not null,
        "language" varchar(12) not null,
        "entries" jsonb not null,
        "hash" char(64) not null,
        "fetched_at" timestamptz not null,
        constraint "translation_catalogue_snapshots_pkey" primary key ("surface", "language"),
        constraint "translation_catalogue_snapshots_surface_check" check ("surface" in ('storefront'))
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "translation_catalogue_snapshots";`);
  }
}
