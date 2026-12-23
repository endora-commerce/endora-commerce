import { Migration } from '@mikro-orm/migrations';

/**
 * The communication-consent register
 * (`specs/215-product-reviews/contracts/communication-consents.md` §4): one row per consent a customer
 * gave to a kind of e-mail, with the text they saw as the proof. A withdrawn consent stays; a consent given
 * again is a new row, and the partial unique index allows one that is not withdrawn per account and purpose.
 *
 * The rows go with the account's row. `purpose_code` and `sales_channel_id` are held by value: the module
 * that declares a purpose may be absent, and the proof outlives the channel.
 */
export class Migration20261223T131723CustomerAccountsCommunicationConsents extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "customer_communication_consents" (
        "id" uuid not null default gen_random_uuid(),
        "customer_account_id" uuid not null,
        "purpose_code" varchar(96) not null,
        "granted_at" timestamptz not null,
        "source" varchar(16) not null,
        "sales_channel_id" uuid not null,
        "provenance_kind" varchar(32) null,
        "provenance_id" uuid null,
        "language" varchar(35) not null,
        "text" text not null,
        "text_hash" char(64) not null,
        "withdrawn_at" timestamptz null,
        "withdrawal_source" varchar(16) null,
        "created_at" timestamptz not null default now(),
        constraint "customer_communication_consents_pkey" primary key ("id"),
        constraint "customer_communication_consents_account_fkey" foreign key ("customer_account_id")
          references "customer_accounts" ("id") on delete cascade,
        constraint "customer_communication_consents_source_chk" check ("source" in ('checkout', 'account')),
        constraint "customer_communication_consents_withdrawal_source_chk" check (
          "withdrawal_source" in ('email_link', 'account')
        ),
        constraint "customer_communication_consents_withdrawal_chk" check (
          ("withdrawn_at" is null) = ("withdrawal_source" is null)
        ),
        constraint "customer_communication_consents_provenance_chk" check (
          ("provenance_kind" is null) = ("provenance_id" is null)
        ),
        constraint "customer_communication_consents_text_chk" check (char_length("text") <= 2000)
      );
    `);
    this.addSql(`
      create unique index "customer_communication_consents_active_uniq"
        on "customer_communication_consents" ("customer_account_id", "purpose_code")
        where "withdrawn_at" is null;
    `);
    // A sender asks which of many accounts agreed to one purpose.
    this.addSql(`
      create index "customer_communication_consents_purpose_active_idx"
        on "customer_communication_consents" ("purpose_code", "customer_account_id")
        where "withdrawn_at" is null;
    `);
    // The account's own rows, withdrawn ones included: its anonymisation and the foreign key.
    this.addSql(`
      create index "customer_communication_consents_account_idx"
        on "customer_communication_consents" ("customer_account_id");
    `);
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "customer_communication_consents";');
  }
}
