import { Migration } from '@mikro-orm/migrations';

/**
 * One consent per account, purpose **and sales channel**, given to a named sender
 * (`specs/215-product-reviews/contracts/communication-consents.md` §4): a consent given in one shop allows
 * no e-mail from another. The proof gains the sender's legal name, the text under the box and the privacy
 * policy as they were shown, and the time of the last e-mail sent under it.
 *
 * A row written before this migration named no sender. It keeps an empty name, which no sales channel's
 * sender has, so it allows no e-mail until the customer agrees again; it stays as the proof it was.
 */
export class Migration20261223T211958CustomerAccountsConsentsPerChannel extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "customer_communication_consents"
        add column "sender_name" varchar(200) not null default '',
        add column "notice" text not null default '',
        add column "privacy_policy_url" text not null default '',
        add column "last_email_at" timestamptz null;
    `);
    this.addSql(`
      alter table "customer_communication_consents"
        alter column "sender_name" drop default,
        alter column "notice" drop default,
        alter column "privacy_policy_url" drop default,
        drop constraint "customer_communication_consents_withdrawal_source_chk",
        add constraint "customer_communication_consents_withdrawal_source_chk" check (
          "withdrawal_source" in ('email_link', 'account', 'sender_changed')
        ),
        add constraint "customer_communication_consents_notice_chk" check (
          char_length("notice") <= 2000 and char_length("privacy_policy_url") <= 2000
        );
    `);
    this.addSql('drop index "customer_communication_consents_active_uniq";');
    this.addSql(`
      create unique index "customer_communication_consents_active_uniq"
        on "customer_communication_consents" ("customer_account_id", "purpose_code", "sales_channel_id")
        where "withdrawn_at" is null;
    `);
    // A sender asks which of many accounts agreed to one purpose on one channel.
    this.addSql('drop index "customer_communication_consents_purpose_active_idx";');
    this.addSql(`
      create index "customer_communication_consents_purpose_active_idx"
        on "customer_communication_consents" ("purpose_code", "sales_channel_id", "customer_account_id")
        where "withdrawn_at" is null;
    `);
  }

  /**
   * The former index allows one consent per account and purpose, so of several the newest stays and the
   * others end. They are written as withdrawn in the account although no customer did that: the former
   * columns have no other way to say it. The same goes for a consent that ended with a changed name.
   */
  override async down(): Promise<void> {
    this.addSql(`
      update "customer_communication_consents" c
         set "withdrawn_at" = now(), "withdrawal_source" = 'account'
       where c."withdrawn_at" is null
         and exists (
           select 1 from "customer_communication_consents" o
            where o."customer_account_id" = c."customer_account_id" and o."purpose_code" = c."purpose_code"
              and o."withdrawn_at" is null and (o."granted_at", o."id") > (c."granted_at", c."id")
         );
    `);
    this.addSql(`
      update "customer_communication_consents" set "withdrawal_source" = 'account'
       where "withdrawal_source" = 'sender_changed';
    `);
    this.addSql('drop index "customer_communication_consents_active_uniq";');
    this.addSql(`
      create unique index "customer_communication_consents_active_uniq"
        on "customer_communication_consents" ("customer_account_id", "purpose_code")
        where "withdrawn_at" is null;
    `);
    this.addSql('drop index "customer_communication_consents_purpose_active_idx";');
    this.addSql(`
      create index "customer_communication_consents_purpose_active_idx"
        on "customer_communication_consents" ("purpose_code", "customer_account_id")
        where "withdrawn_at" is null;
    `);
    this.addSql(`
      alter table "customer_communication_consents"
        drop constraint "customer_communication_consents_notice_chk",
        drop constraint "customer_communication_consents_withdrawal_source_chk",
        add constraint "customer_communication_consents_withdrawal_source_chk" check (
          "withdrawal_source" in ('email_link', 'account')
        ),
        drop column "sender_name",
        drop column "notice",
        drop column "privacy_policy_url",
        drop column "last_email_at";
    `);
  }
}
