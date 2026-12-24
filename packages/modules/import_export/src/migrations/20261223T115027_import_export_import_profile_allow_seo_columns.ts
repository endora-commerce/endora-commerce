import { Migration } from '@mikro-orm/migrations';

/**
 * Spec 216 (`specs/216-seo-metadata-import-export/data-model.md` §5; FR-010) — an import profile's
 * **Allow SEO metadata columns**. Off by default, so every profile that exists when this runs keeps
 * ignoring a products file's `seo:*` columns until an operator ticks it. Only this module's own
 * table is touched.
 *
 * Registration is a regeneration: run `pnpm --filter backend run composer:generate` and commit the
 * result.
 */
export class Migration20261223T115027ImportExportImportProfileAllowSeoColumns extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "import_profiles" add column if not exists "allow_seo_columns" boolean not null default false;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "import_profiles" drop column if exists "allow_seo_columns";`);
  }
}
