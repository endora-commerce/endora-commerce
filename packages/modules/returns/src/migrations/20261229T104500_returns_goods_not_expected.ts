import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #905 — whether goods come back is judged by whether the shop had started
 * the order, not by whether it had completed it, and an operator can say it.
 * `withdrawn_before_completion` is renamed to what it means now; no release
 * carried it, and the cases that have it keep their value.
 *
 * The reason may be missing where it was given: the erasure of the customer's
 * data clears it. Rolling back drops what operators said and keeps the value.
 */
export class Migration20261229T104500ReturnsGoodsNotExpected extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "return_cases" rename column "withdrawn_before_completion" to "goods_not_expected";`);
    this.addSql(`
      alter table "return_cases"
        add column if not exists "goods_stated_at" timestamptz null,
        add column if not exists "goods_not_expected_reason" text null,
        add column if not exists "goods_stated_by_admin_user_id" uuid null;
    `);
    this.addSql(`
      alter table "return_cases"
        add constraint "return_cases_goods_stated_check"
        check ("goods_stated_at" is not null
          or ("goods_not_expected_reason" is null and "goods_stated_by_admin_user_id" is null));
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "return_cases" drop constraint if exists "return_cases_goods_stated_check";`);
    this.addSql(`
      alter table "return_cases"
        drop column if exists "goods_stated_by_admin_user_id",
        drop column if exists "goods_not_expected_reason",
        drop column if exists "goods_stated_at";
    `);
    this.addSql(`alter table "return_cases" rename column "goods_not_expected" to "withdrawn_before_completion";`);
  }
}
