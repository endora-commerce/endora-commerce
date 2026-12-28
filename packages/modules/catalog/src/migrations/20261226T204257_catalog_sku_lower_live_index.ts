import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3410 — a lookup by SKU that ignores letter case.
 *
 * `catalogProductReadPort.findBySkus` / `findVariantsBySkus` with `matchCase: 'insensitive'`
 * compare `lower("sku")` among live rows: the quick-order import's second pass for a SKU it did
 * not find as written. Neither `products_sku_live_unique` nor the plain `sku` indexes serve an
 * expression, so each table gets one on `lower("sku")` with the same predicate as its unique
 * index, `where "deleted_at" is null`.
 *
 * They are plain indexes, not unique ones: a SKU stays unique case-sensitively, and `DEMO-X` and
 * `demo-x` may both be live.
 *
 * The builds run inside the single `allOrNothing` migrate transaction, so `CONCURRENTLY` is
 * impossible and each plain build holds a SHARE lock on its table — writes to products and variants
 * wait — for the whole migrate run. On a large catalogue ops may pre-create both indexes
 * `CONCURRENTLY` out of band, under the exact names below, before deploying; `if not exists` then
 * makes this migration a no-op (the precedent is
 * `20261216T101038_catalog_products_attribute_values_gin.ts`). Run each statement on its own,
 * outside a transaction:
 *
 *     create index concurrently if not exists "products_sku_lower_live_index"
 *       on "products" (lower("sku")) where "deleted_at" is null;
 *     create index concurrently if not exists "product_variants_sku_lower_live_index"
 *       on "product_variants" (lower("sku")) where "deleted_at" is null;
 */
export class Migration20261226T204257CatalogSkuLowerLiveIndex extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create index if not exists "products_sku_lower_live_index" on "products" (lower("sku")) where "deleted_at" is null;`,
    );
    this.addSql(
      `create index if not exists "product_variants_sku_lower_live_index" on "product_variants" (lower("sku")) where "deleted_at" is null;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "product_variants_sku_lower_live_index";`);
    this.addSql(`drop index if exists "products_sku_lower_live_index";`);
  }
}
