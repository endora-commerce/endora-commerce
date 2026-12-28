import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #2556 — `order_items.product_names`: the product's name in every language of the order's
 * channel, as it stood at placement. A document that prints a line in a second language reads it
 * here, so a product renamed or deleted since does not change what the order says was bought.
 * Nullable, and nothing is filled in: no record says what an older line's product was called in
 * the other languages, so such a line keeps the one name of its snapshot.
 */
export class Migration20261226T101502OrdersOrderItemProductNames extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "order_items" add column if not exists "product_names" jsonb null;');
  }

  override async down(): Promise<void> {
    this.addSql('alter table "order_items" drop column if exists "product_names";');
  }
}
