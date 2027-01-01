import { Migration } from '@mikro-orm/migrations';

/**
 * Feature 220 — per-page robots directives and canonical overrides
 * (`specs/220-page-robots-canonical/data-model.md`).
 *
 * Five nullable columns on `seo_meta_overrides`, beside the title and description overrides and at
 * their scopes: `robots` (one of the four *Default robots* spellings) and the canonical override as
 * `canonical_kind` (`self` | `entity` | `path`) with its target — an identity (`canonical_entity_type`,
 * `canonical_entity_id`, no foreign key: the target is another module's row, and a deleted target is a
 * reported state, not a cascade) or a storefront path kept as written, language prefix included.
 * `NULL` everywhere is *inherit*, so existing rows need no backfill and nothing changes for them.
 *
 * Two checks no decorator expresses — the robots token, and exactly one canonical shape with a path
 * that starts with one `/`, each branch spelled with `is not null` so that no `NULL` comparison lets a
 * row through — and one partial index for the reverse lookup "which pages name this one".
 * Every statement is guarded, so a second run is a no-op. `down()` drops the index, the checks and the
 * columns: nothing outside this module reads them, and `seo_meta_overrides` is `seo`'s own table.
 */
export class Migration20261222T185627SeoPageDirectives extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "seo_meta_overrides"
        add column if not exists "robots" varchar(20) null,
        add column if not exists "canonical_kind" varchar(8) null,
        add column if not exists "canonical_entity_type" varchar(32) null,
        add column if not exists "canonical_entity_id" uuid null,
        add column if not exists "canonical_path" varchar(2048) null;
    `);
    this.addSql(`alter table "seo_meta_overrides" drop constraint if exists "seo_meta_overrides_robots_chk";`);
    this.addSql(`
      alter table "seo_meta_overrides"
        add constraint "seo_meta_overrides_robots_chk" check (
          "robots" is null or "robots" in ('INDEX, FOLLOW', 'NOINDEX, FOLLOW', 'INDEX, NOFOLLOW', 'NOINDEX, NOFOLLOW')
        );
    `);
    this.addSql(`alter table "seo_meta_overrides" drop constraint if exists "seo_meta_overrides_canonical_chk";`);
    this.addSql(`
      alter table "seo_meta_overrides"
        add constraint "seo_meta_overrides_canonical_chk" check (
          (("canonical_kind" is null or "canonical_kind" = 'self')
            and "canonical_entity_type" is null and "canonical_entity_id" is null and "canonical_path" is null)
          or ("canonical_kind" is not null and "canonical_kind" = 'entity'
            and "canonical_entity_type" is not null and "canonical_entity_type" in ('product', 'category', 'cms_page')
            and "canonical_entity_id" is not null and "canonical_path" is null)
          or ("canonical_kind" is not null and "canonical_kind" = 'path'
            and "canonical_path" is not null and "canonical_path" like '/%' and "canonical_path" not like '//%'
            and "canonical_entity_type" is null and "canonical_entity_id" is null)
        );
    `);
    this.addSql(`
      create index if not exists "seo_meta_overrides_canonical_target_idx"
        on "seo_meta_overrides" ("canonical_entity_id")
        where "canonical_kind" = 'entity';
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "seo_meta_overrides_canonical_target_idx";`);
    this.addSql(`alter table "seo_meta_overrides" drop constraint if exists "seo_meta_overrides_canonical_chk";`);
    this.addSql(`alter table "seo_meta_overrides" drop constraint if exists "seo_meta_overrides_robots_chk";`);
    this.addSql(`
      alter table "seo_meta_overrides"
        drop column if exists "canonical_path",
        drop column if exists "canonical_entity_id",
        drop column if exists "canonical_entity_type",
        drop column if exists "canonical_kind",
        drop column if exists "robots";
    `);
  }
}
