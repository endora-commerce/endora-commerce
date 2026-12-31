import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3755 — `newsletter_erasure_notices`: the e-mails that tell an erased subscriber's address that it is
 * off the list and that a proof of its consents is kept, waiting to be sent. A row holds the address only
 * while its message is on its way, and is deleted once the message is sent or given up. One waits per
 * address at most, which is what makes a second erasure of the address beside the first add none.
 *
 * Registration is a regeneration: run
 * `pnpm --filter backend run composer:generate` and commit the result. An
 * unregistered migration does not run, and the round-trip guard fails the
 * build for it.
 *
 * This stamp orders this migration against its own module's migrations and
 * against nothing else. It references no table another module owns.
 */
export class Migration20261231T175109NewsletterErasureNotices extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "newsletter_erasure_notices" (
      "id" uuid not null,
      "email" varchar(320) not null,
      "sales_channel_id" uuid null,
      "language" varchar(16) null,
      "kept_until" timestamptz not null,
      "finished_at" timestamptz null,
      "created_at" timestamptz not null default now(),
      constraint "newsletter_erasure_notices_pkey" primary key ("id"),
      constraint "newsletter_erasure_notices_email_unique" unique ("email")
    );`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "newsletter_erasure_notices";`);
  }
}
