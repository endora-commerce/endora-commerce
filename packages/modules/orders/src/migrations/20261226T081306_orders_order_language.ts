import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3346 — `orders.language`: the channel language an order was placed in,
 * the one its products' and methods' names are stored in and every message about
 * it is written in. Nullable, and nothing is filled in for older orders: no
 * record says what language they were placed in, so the language is worked out
 * when a message is sent.
 */
export class Migration20261226T081306OrdersOrderLanguage extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "orders" add column if not exists "language" varchar(35) null;');
  }

  override async down(): Promise<void> {
    this.addSql('alter table "orders" drop column if exists "language";');
  }
}
