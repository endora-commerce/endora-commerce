import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3174 — a completed password reset proves the address its link was sent
 * to, so the token is bound to that address: `recipient_proof` is a digest of
 * the raw token and the address (`services/reset-token.ts`).
 *
 * A token issued before this column existed has none: it still sets a password
 * and proves no address. Tokens live one hour.
 */
export class Migration20261225T024500CustomerAccountsResetTokenRecipient extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "password_reset_tokens" add column "recipient_proof" varchar(64) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "password_reset_tokens" drop column "recipient_proof";`);
  }
}
