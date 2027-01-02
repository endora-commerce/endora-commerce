import { Migration } from '@mikro-orm/migrations';

/**
 * `payments.closed_at`: when an operator closed an attempt that had no result (issue #3807). Empty
 * for every attempt that ended by itself, the ones already there included.
 */
export class Migration20261231T215500PaymentsAttemptClosedAt extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "payments" add column "closed_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "payments" drop column "closed_at";`);
  }
}
