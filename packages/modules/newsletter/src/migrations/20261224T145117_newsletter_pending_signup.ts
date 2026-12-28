import { Migration } from '@mikro-orm/migrations';

/**
 * The sign-up that waits for its confirmation link, and the confirmation e-mails
 * an address was sent lately (`NewsletterSubscriber.pendingSignup`,
 * `.confirmationSends`).
 *
 * Nothing is backfilled: a subscriber that is `pending` now has no sign-up id,
 * and neither has the link it was sent, so that link still confirms it.
 */
export class Migration20261224T145117NewsletterPendingSignup extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "newsletter_subscribers" add column "pending_signup" jsonb null, add column "confirmation_sends" jsonb not null default '[]';`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "newsletter_subscribers" drop column "pending_signup", drop column "confirmation_sends";`);
  }
}
