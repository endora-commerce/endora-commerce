import { Migration } from '@mikro-orm/migrations';

/**
 * Spec 216 (`specs/216-seo-metadata-import-export/data-model.md` §2 – §3) — the applied imports of
 * the SEO metadata sheet, and the overrides each one changed, from which it is undone. Two new
 * tables; `seo_meta_overrides` is not touched.
 */
export class Migration20261223T125545SeoMetaImports extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "seo_meta_imports" (
        "id" uuid not null,
        "created_at" timestamptz not null,
        "file_name" varchar(255) null,
        "actor_admin_user_id" uuid null,
        "counts" jsonb not null,
        "revertible" boolean not null default true,
        "undo_status" varchar(24) not null default 'none',
        "reverted_at" timestamptz null,
        constraint "seo_meta_imports_pkey" primary key ("id"),
        constraint "seo_meta_imports_undo_status_check"
          check ("undo_status" in ('none', 'reverted', 'partially_reverted'))
      );
    `);
    this.addSql(`create index "seo_meta_imports_created_at_index" on "seo_meta_imports" ("created_at");`);
    this.addSql(`
      create table "seo_meta_import_items" (
        "id" uuid not null,
        "import_id" uuid not null,
        "ordinal" integer not null,
        "override_id" uuid not null,
        "entity_type" varchar(32) not null,
        "entity_id" uuid not null,
        "locale" varchar(10) not null,
        "before" jsonb null,
        "after" jsonb null,
        constraint "seo_meta_import_items_pkey" primary key ("id"),
        constraint "seo_meta_import_items_import_id_ordinal_unique" unique ("import_id", "ordinal"),
        constraint "seo_meta_import_items_import_id_foreign" foreign key ("import_id")
          references "seo_meta_imports" ("id") on delete cascade
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "seo_meta_import_items";`);
    this.addSql(`drop table if exists "seo_meta_imports";`);
  }
}
