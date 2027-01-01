import { Migration } from '@mikro-orm/migrations';

const TABLE = '"customer_communication_consent_proofs"';

/**
 * Issue #3755 — the proof archive keeps newsletter consents as well as an account's. A proof names its
 * `kind`; every proof kept so far is an account's. A newsletter consent brings its type, its wording as rich
 * text, its double opt-in confirmation and its own sources and endings, and it may come without a sales
 * channel, a sender, a notice or a policy link, which the newsletter never recorded. The consent's code is
 * kept in `purpose_code`, and `granted_at`, `source` and `language` serve both kinds as they are.
 *
 * An account's proof still has every column it had (`kind_chk`); a newsletter proof always has its type and
 * its encrypted address, without which it is not kept.
 *
 * `down()` deletes the newsletter proofs, which the narrower table cannot hold.
 */
export class Migration20261231T162507CustomerAccountsConsentProofKinds extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table ${TABLE}
        add column "kind" varchar(16) not null default 'account',
        add column "consent_type" varchar(16) null,
        add column "text_rich" jsonb null,
        add column "confirmed_at" timestamptz null,
        alter column "sales_channel_id" drop not null,
        alter column "sender_name" drop not null,
        alter column "notice" drop not null,
        alter column "privacy_policy_url" drop not null,
        alter column "ending" type varchar(32);
    `);
    this.addSql(`
      alter table ${TABLE}
        drop constraint "customer_communication_consent_proofs_source_chk",
        drop constraint "customer_communication_consent_proofs_ending_chk",
        add constraint "customer_communication_consent_proofs_source_chk" check (
          "source" in ('checkout', 'account', 'cms-block', 'storefront', 'registration', 'admin', 'api')
        ),
        add constraint "customer_communication_consent_proofs_ending_chk" check (
          "ending" in ('email_link', 'account', 'sender_changed', 'anonymized', 'unsubscribed', 'subscriber_deleted')
        ),
        add constraint "customer_communication_consent_proofs_kind_chk" check (
          ("kind" = 'account'
            and "sales_channel_id" is not null
            and "sender_name" is not null
            and "notice" is not null
            and "privacy_policy_url" is not null
            and "consent_type" is null
            and "text_rich" is null
            and "confirmed_at" is null)
          or ("kind" = 'newsletter' and "consent_type" is not null and "address_envelope" is not null)
        );
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`delete from ${TABLE} where "kind" <> 'account';`);
    this.addSql(`
      alter table ${TABLE}
        drop constraint "customer_communication_consent_proofs_kind_chk",
        drop constraint "customer_communication_consent_proofs_source_chk",
        drop constraint "customer_communication_consent_proofs_ending_chk",
        add constraint "customer_communication_consent_proofs_source_chk" check ("source" in ('checkout', 'account')),
        add constraint "customer_communication_consent_proofs_ending_chk" check (
          "ending" in ('email_link', 'account', 'sender_changed', 'anonymized')
        );
    `);
    this.addSql(`
      alter table ${TABLE}
        drop column "kind",
        drop column "consent_type",
        drop column "text_rich",
        drop column "confirmed_at",
        alter column "sales_channel_id" set not null,
        alter column "sender_name" set not null,
        alter column "notice" set not null,
        alter column "privacy_policy_url" set not null,
        alter column "ending" type varchar(16);
    `);
  }
}
