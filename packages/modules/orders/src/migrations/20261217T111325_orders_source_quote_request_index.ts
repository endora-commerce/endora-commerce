import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/213-quote-base-document/` (research R-06) — a partial index on the quote an Order was
 * placed from. Placement and `OrderQuoteSourcePort.lockForSupersession` count the Orders naming a
 * quote while they hold `orders`' advisory lock on it; without this index each count scanned every
 * order, under the lock. Partial (`where … is not null`): most orders name no quote, and the count
 * never asks for `null`.
 *
 * A plain `create index`, not `concurrently`: the migrator runs every pending migration in one
 * transaction. It holds a `share` lock on `orders` while the index is built, so writes to `orders`
 * wait for it; the release's upgrade notes say to stop every API and worker process first. A
 * `lock_timeout` of three seconds, as in `quote_requests`' migration of the same release: a busy
 * table fails the migration, which changes nothing, instead of queueing every write behind it; run
 * it again when the table is quiet.
 */
export class Migration20261217T111325OrdersSourceQuoteRequestIndex extends Migration {
  override async up(): Promise<void> {
    this.addSql(`set local lock_timeout = '3s';`);
    this.addSql(
      `create index "orders_source_quote_request_id_index" on "orders" ("source_quote_request_id") where "source_quote_request_id" is not null;`,
    );
    // The migrator runs every pending migration in one transaction: the next one gets the default.
    this.addSql(`set local lock_timeout to default;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "orders_source_quote_request_id_index";`);
  }
}
