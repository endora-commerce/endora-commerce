import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3896 — who pays for sending the goods back, as the customer was told when the case was
 * filed. Nullable and not back-filled: a case filed before said nothing, and still says nothing.
 */
export class Migration20261231T120000ReturnsStatedCostBearer extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "return_cases" add column if not exists "stated_cost_bearer" varchar(16) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "return_cases" drop column if exists "stated_cost_bearer";`);
  }
}
