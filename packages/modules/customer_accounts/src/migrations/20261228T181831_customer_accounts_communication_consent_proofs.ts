import { Migration } from '@mikro-orm/migrations';

/**
 * The proof archive of e-mail consents (issue #3020,
 * `specs/215-product-reviews/contracts/consent-proofs.md` §1). The anonymisation of an account moves its
 * consents here, without the account's id and with the e-mail address encrypted. Nothing is moved now: the
 * consents of accounts anonymised before are gone.
 *
 * `down()` drops the archive, and with it every proof kept since.
 */
export class Migration20261228T181831CustomerAccountsCommunicationConsentProofs extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "customer_communication_consent_proofs" (
        "id" uuid not null,
        "purpose_code" varchar(96) not null,
        "sales_channel_id" uuid not null,
        "granted_at" timestamptz not null,
        "source" varchar(16) not null,
        "language" varchar(35) not null,
        "sender_name" varchar(200) not null,
        "text" text not null,
        "notice" text not null,
        "privacy_policy_url" text not null,
        "provenance_kind" varchar(32) null,
        "provenance_id" uuid null,
        "ended_at" timestamptz not null,
        "ending" varchar(16) not null,
        "last_email_at" timestamptz null,
        "address_envelope" jsonb null,
        "archived_at" timestamptz not null,
        "delete_after" timestamptz not null,
        constraint "customer_communication_consent_proofs_pkey" primary key ("id"),
        constraint "customer_communication_consent_proofs_source_chk" check ("source" in ('checkout', 'account')),
        constraint "customer_communication_consent_proofs_ending_chk" check (
          "ending" in ('email_link', 'account', 'sender_changed', 'anonymized')
        ),
        constraint "customer_communication_consent_proofs_provenance_chk" check (
          ("provenance_kind" is null) = ("provenance_id" is null)
        )
      );
    `);
    this.addSql(`
      create index "customer_communication_consent_proofs_delete_after_idx"
        on "customer_communication_consent_proofs" ("delete_after");
    `);
    this.addSql(`
      create index "customer_communication_consent_proofs_provenance_idx"
        on "customer_communication_consent_proofs" ("provenance_kind", "provenance_id")
        where "provenance_id" is not null;
    `);
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "customer_communication_consent_proofs";');
  }
}
