import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3088 — the Global keys a category had before, so that what stored it by its slug (a Page
 * Builder block, an e-mail template) still finds it. One row per key: the last category that had it.
 *
 * Starts empty; `20261226T152659_catalog_product_former_slugs` fills it from the audit log. `down()` loses the record.
 */
export class Migration20261226T135650CatalogCategoryFormerSlugs extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "category_former_slugs" (
      "slug" varchar(160) not null,
      "category_id" uuid not null,
      "replaced_at" timestamptz not null default now(),
      constraint "category_former_slugs_pkey" primary key ("slug"),
      constraint "category_former_slugs_category_id_foreign"
        foreign key ("category_id") references "categories" ("id") on delete cascade
    );`);
    this.addSql(`create index if not exists "category_former_slugs_category_idx" on "category_former_slugs" ("category_id");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "category_former_slugs";`);
  }
}
