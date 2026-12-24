import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3174 — a verification link proves the address it was sent to, so its
 * token is bound to that address: `recipient_proof` is a digest of the raw
 * token and the address (`services/verification-token.ts`).
 *
 * A token issued before this column existed has none, and the raw token is not
 * stored, so none can be computed: such a link is refused, and the account
 * holder asks for a new one. Tokens live 48 hours.
 */
export class Migration20261224T214500OrganizationsVerificationTokenRecipient extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "email_verification_tokens" add column "recipient_proof" varchar(64) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "email_verification_tokens" drop column "recipient_proof";`);
  }
}
