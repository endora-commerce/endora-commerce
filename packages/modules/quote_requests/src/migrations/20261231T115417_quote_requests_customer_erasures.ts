import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3914 — the anonymised accounts whose own texts were removed from the quote requests, and
 * by which version of the rules. An account without a row is taken up by the daily pass, so the
 * ones anonymised before this table existed need no backfill.
 *
 * The foreign key points at a table of a binding `dependency` this module already declares.
 */
export class Migration20261231T115417QuoteRequestsCustomerErasures extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "quote_request_customer_erasures" (
        "customer_account_id" uuid not null,
        "rules_version" integer not null,
        "erased_at" timestamptz not null default now(),
        constraint "quote_request_customer_erasures_pkey" primary key ("customer_account_id"),
        constraint "quote_request_customer_erasures_customer_account_fk"
          foreign key ("customer_account_id") references "customer_accounts" ("id") on delete cascade
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "quote_request_customer_erasures";');
  }
}
