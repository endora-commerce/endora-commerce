import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3346 — `return_cases.language`: the language a guest asked for the verification link in,
 * and the one every e-mail about their case is written in. Null on an account's case, whose e-mails
 * take the order's or the account's language, and on a guest's case filed before this column:
 * those stay in their channel's default language.
 */
export class Migration20261226T091959ReturnsCaseLanguage extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "return_cases" add column if not exists "language" varchar(35) null;');
  }

  override async down(): Promise<void> {
    this.addSql('alter table "return_cases" drop column if exists "language";');
  }
}
