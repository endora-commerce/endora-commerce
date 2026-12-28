import { Migration } from '@mikro-orm/migrations';

/**
 * `return_cases.settlement_decision` and `settlement_decided_at` (issue #2903):
 * what a settlement decided, stored before its money moves and cleared when
 * the case is resolved, so a retry finishes the same settlement.
 *
 * Every existing case has none, which is the truth: a settlement an older
 * version left unfinished stored nothing, and is recognised by the correction,
 * refund or credit it made. `filed_before_decisions` marks the unsettled cases
 * that can have such an attempt; a case filed later cannot. The partial index answers "does this order have an
 * unfinished settlement", which is rare, so it stays near empty.
 *
 * `down()` drops the columns; a settlement unfinished then is again known only
 * by what it made.
 */
export class Migration20261226T082347ReturnsSettlementDecision extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "return_cases"
        add column if not exists "settlement_decision" jsonb null,
        add column if not exists "settlement_decided_at" timestamptz null,
        add column if not exists "filed_before_decisions" boolean not null default false;
    `);
    this.addSql(`
      update "return_cases" set "filed_before_decisions" = true
        where "resolution_type" is null and "order_id" is not null;
    `);
    this.addSql(`
      create index if not exists "return_cases_unfinished_settlement_idx"
        on "return_cases" ("order_id") where "settlement_decided_at" is not null;
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "return_cases_unfinished_settlement_idx";`);
    this.addSql(`
      alter table "return_cases"
        drop column if exists "filed_before_decisions",
        drop column if exists "settlement_decided_at",
        drop column if exists "settlement_decision";
    `);
  }
}
