import { Migration } from '@mikro-orm/migrations';

/**
 * Variant SKUs in a stock synchronisation — issue #3558.
 *
 * `stock_sync_items.variant_id` is the variant a staged SKU resolved to, beside its product; it
 * stays null for a product's own SKU and for an unknown one. `stock_syncs.variant_stock` holds
 * what the completion did with the products that have variants; null on a run that completed
 * before this, or did not complete. No foreign key: `variant_id` is `catalog`'s, as `product_id` is.
 */
export class Migration20261227T234423InventoryStockSyncVariants extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "stock_sync_items" add column if not exists "variant_id" uuid null;`);
    this.addSql(`alter table "stock_syncs" add column if not exists "variant_stock" jsonb null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "stock_syncs" drop column if exists "variant_stock";`);
    this.addSql(`alter table "stock_sync_items" drop column if exists "variant_id";`);
  }
}
