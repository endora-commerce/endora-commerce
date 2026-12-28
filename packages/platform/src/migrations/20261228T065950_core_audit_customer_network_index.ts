import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3585 — a partial expression index on the customer an audit row names,
 * for the rows whose IP address or user agent a customer may have caused.
 *
 * When a customer is anonymised, `AuditRedactionService` also erases the IP
 * address and the user agent of the rows the customer caused beyond the
 * redaction's named targets. It finds them by equality on the customer's id, in
 * a closed set of shapes: the acting customer, the impersonated customer with no
 * operator named, or the customer actor a `tenant.escape_hatch` row keeps in
 * its state. Without this index each anonymisation scanned the whole table. The
 * service repeats the expression and the predicate below **verbatim**, so the
 * planner uses the index; change one and the other in the same change.
 *
 * Partial: most rows name an operator, or hold no IP address or user agent, or
 * hold them already erased (`'[erased]'`, `AUDIT_ERASED_MARKER`), and the
 * redaction never asks for those.
 *
 * Not `concurrently`: the migrator runs every pending migration in one
 * transaction. The build holds a `share` lock on `audit_log_entries`, so every
 * write to it, and with it every audited write, waits until the build ends; the
 * release's upgrade notes say to stop every API and worker process first. A
 * `lock_timeout` of three seconds, as in `orders`' `source_quote_request_id`
 * index migration: a busy table fails the migration, which changes nothing, instead of
 * queueing every write behind it; run it again when the table is quiet.
 *
 * On a large `audit_log_entries` table an operator may build the index
 * beforehand, out of band, under the exact name below; `if not exists` then
 * makes this migration a no-op (the precedent is
 * `20261223T082202_orders_source_quote_request_index`):
 *
 *     create index concurrently if not exists "audit_log_entries_customer_network_idx"
 *       on "audit_log_entries" ((coalesce(
 *         "actor_customer_account_id"::text, "impersonated_customer_account_id"::text,
 *         case when "action" = 'tenant.escape_hatch' and "state_after"->'actor'->>'kind' = 'customer'
 *           then "state_after"->'actor'->>'id' end)))
 *       where "actor_admin_user_id" is null
 *         and ("actor_customer_account_id" is not null or "impersonated_customer_account_id" is not null
 *           or "action" = 'tenant.escape_hatch')
 *         and (("ip_address" is not null and "ip_address" <> '[erased]')
 *           or ("user_agent" is not null and "user_agent" <> '[erased]'));
 *
 * A concurrent build that fails leaves an invalid index under that name, which
 * `if not exists` would take as built: the upgrade note says to drop it and
 * build again.
 *
 * Registration is a regeneration: run
 * `pnpm --filter backend run composer:generate` and commit the result. An
 * unregistered migration does not run, and the round-trip guard fails the
 * build for it.
 *
 * This stamp orders this migration against its own module's migrations and
 * against nothing else. It references no table another module owns.
 */
export class Migration20261228T065950CoreAuditCustomerNetworkIndex extends Migration {
  override async up(): Promise<void> {
    this.addSql(`set local lock_timeout = '3s';`);
    this.addSql(
      `create index if not exists "audit_log_entries_customer_network_idx" on "audit_log_entries" ((coalesce(` +
        `"actor_customer_account_id"::text, "impersonated_customer_account_id"::text, ` +
        `case when "action" = 'tenant.escape_hatch' and "state_after"->'actor'->>'kind' = 'customer' ` +
        `then "state_after"->'actor'->>'id' end))) ` +
        `where "actor_admin_user_id" is null ` +
        `and ("actor_customer_account_id" is not null or "impersonated_customer_account_id" is not null ` +
        `or "action" = 'tenant.escape_hatch') ` +
        `and (("ip_address" is not null and "ip_address" <> '[erased]') ` +
        `or ("user_agent" is not null and "user_agent" <> '[erased]'));`,
    );
    // The migrator runs every pending migration in one transaction: the next one gets the default.
    this.addSql(`set local lock_timeout to default;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "audit_log_entries_customer_network_idx";`);
  }
}
