import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #377 — which images of a product's gallery show which of its variants. A link goes with its
 * image and with its variant. That both are of one product is checked by the write: neither ever
 * moves to another product.
 */
export class Migration20261228T122843CatalogVariantGalleryItems extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "product_variant_gallery_items" (
      "variant_id" uuid not null,
      "gallery_item_id" uuid not null,
      constraint "product_variant_gallery_items_pkey" primary key ("variant_id", "gallery_item_id"),
      constraint "product_variant_gallery_items_variant_id_foreign"
        foreign key ("variant_id") references "product_variants" ("id") on delete cascade,
      constraint "product_variant_gallery_items_gallery_item_id_foreign"
        foreign key ("gallery_item_id") references "gallery_items" ("id") on delete cascade
    );`);
    this.addSql(`create index if not exists "product_variant_gallery_items_gallery_item_idx" on "product_variant_gallery_items" ("gallery_item_id");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "product_variant_gallery_items";`);
  }
}
