import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #905 — whether the shop has received money for the order a consumer withdrew from: while it
 * has not, there is nothing to reimburse and no deadline runs. Open cases start as owed, and the
 * hourly `returns-housekeeping` judges them.
 */
export class Migration20261229T131500ReturnsNothingOwed extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "return_cases" add column if not exists "nothing_owed" boolean not null default false;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "return_cases" drop column if exists "nothing_owed";`);
  }
}
