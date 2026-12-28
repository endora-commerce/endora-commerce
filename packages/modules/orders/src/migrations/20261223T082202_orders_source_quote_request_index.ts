import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/219-quote-base-document/` (research R-06) — a partial index on the quote an Order was
 * placed from. Placement and `OrderQuoteSourcePort.lockForSupersession` count the Orders naming a
 * quote while they hold `orders`' advisory lock on it; without this index each count scanned every
 * order, under the lock. Partial (`where … is not null`): most orders name no quote, and the count
 * never asks for `null`.
 *
 * Not `concurrently`: the migrator runs every pending migration in one transaction. The build holds
 * a `share` lock on `orders`, so writes to `orders` wait for it; the release's upgrade notes say to
 * stop every API and worker process first. A `lock_timeout` of three seconds, as in
 * `quote_requests`' migration of the same release: a busy table fails the migration, which changes
 * nothing, instead of queueing every write behind it; run it again when the table is quiet.
 *
 * On a large `orders` table an operator may build the index beforehand, out of band, under the exact
 * name below; `if not exists` then makes this migration a no-op (the precedent is
 * `20261222T202120_orders_order_items_product_order_idx`):
 *
 *     create index concurrently if not exists "orders_source_quote_request_id_index"
 *       on "orders" ("source_quote_request_id") where "source_quote_request_id" is not null;
 *
 * A concurrent build that fails leaves an invalid index under that name, which `if not exists` would
 * take as built: the upgrade note says to drop it and build again.
 */
export class Migration20261223T082202OrdersSourceQuoteRequestIndex extends Migration {
  override async up(): Promise<void> {
    this.addSql(`set local lock_timeout = '3s';`);
    this.addSql(
      `create index if not exists "orders_source_quote_request_id_index" on "orders" ("source_quote_request_id") where "source_quote_request_id" is not null;`,
    );
    // The migrator runs every pending migration in one transaction: the next one gets the default.
    this.addSql(`set local lock_timeout to default;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "orders_source_quote_request_id_index";`);
  }
}
