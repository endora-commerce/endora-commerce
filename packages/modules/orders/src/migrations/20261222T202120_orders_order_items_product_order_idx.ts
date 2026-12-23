import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/215-product-reviews/` (PR B3b) — an index on `order_items (product_id, order_id)`, which
 * serves `OrderReadPort.listPurchasesOfProductForCustomer`: the orders of one organisation that hold a
 * line of one product. Without it every order of the organisation is probed for its lines, which for
 * an ordinary product in an organisation with 50 000 orders took about 96 ms a call, against about
 * 1.3 ms with it (400 000 orders, 1 600 000 lines), and the daily re-check of product reviews makes up
 * to 10 000 such calls.
 *
 * The build runs inside the single `allOrNothing` migrate transaction, so `CONCURRENTLY` is impossible
 * and the plain build holds a SHARE lock on `order_items` — writes wait — for the whole migrate run. On
 * a large table ops may pre-create the index out of band, under the exact name below, before
 * deploying; `if not exists` then makes this migration a no-op (the precedent is `catalog`'s
 * `20261216T101038_catalog_products_attribute_values_gin.ts`).
 *
 *     create index concurrently if not exists "order_items_product_id_order_id_index"
 *       on "order_items" ("product_id", "order_id");
 */
export class Migration20261222T202120OrdersOrderItemsProductOrderIdx extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      'create index if not exists "order_items_product_id_order_id_index" on "order_items" ("product_id", "order_id");',
    );
  }

  override async down(): Promise<void> {
    this.addSql('drop index if exists "order_items_product_id_order_id_index";');
  }
}
