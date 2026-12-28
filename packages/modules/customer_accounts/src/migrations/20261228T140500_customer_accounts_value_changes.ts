import { Migration } from '@mikro-orm/migrations';

/**
 * A customer account's own record of the values its writes changed (issue #3627;
 * `specs/conventions/audit-state.md` §3). The platform audit log names the changed fields and
 * points at a row by `valueChangeId`; the history on the customer page shows the values from here.
 * The rows go with the account (`on delete cascade`).
 */
export class Migration20261228T140500CustomerAccountsValueChanges extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "customer_account_value_changes" (
        "id" uuid not null default gen_random_uuid(),
        "customer_account_id" uuid not null,
        "before" jsonb not null,
        "after" jsonb not null,
        "before_move" boolean not null default false,
        "at" timestamptz not null default now(),
        constraint "customer_account_value_changes_pkey" primary key ("id"),
        constraint "customer_account_value_changes_account_fk" foreign key ("customer_account_id")
          references "customer_accounts" ("id") on delete cascade
      );
    `);
    this.addSql(
      `create index "customer_account_value_changes_account_idx" on "customer_account_value_changes" ("customer_account_id");`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "customer_account_value_changes";`);
  }
}
