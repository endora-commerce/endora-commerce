import { Migration } from '@mikro-orm/migrations';

/**
 * The bank account a consumer's refund goes to when their payment cannot be returned the way it
 * came, and their consent to a transfer (issue #905; Directive 2011/83 art. 13(1)):
 *
 * - `refund_account_number`: an IBAN. Personal data: cleared with the customer's data and once the
 *   refund no longer needs it.
 * - `refund_account_rejected`: a number was sent with the withdrawal and was not kept, because it
 *   was no valid one. The withdrawal stands; the acknowledgement says so.
 * - `refund_method_consent_*`: when the consumer consented, through the storefront or as recorded
 *   by an operator, with the operator's evidence note.
 *
 * `null` on every case filed before: nothing was asked. Only this module's own table is touched.
 */
export class Migration20261227T180000ReturnsRefundAccount extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "return_cases"
        add column if not exists "refund_account_number" text null,
        add column if not exists "refund_account_rejected" boolean null,
        add column if not exists "refund_method_consent_at" timestamptz null,
        add column if not exists "refund_method_consent_source" varchar(32) null,
        add column if not exists "refund_method_consent_note" text null,
        add column if not exists "refund_method_consent_by_admin_user_id" uuid null;
    `);
    // The hourly pass that clears the numbers no refund needs any more reads only these.
    this.addSql(`
      create index if not exists "return_cases_refund_account_idx"
        on "return_cases" ("closed_at")
        where "refund_account_number" is not null;
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "return_cases_refund_account_idx";`);
    this.addSql(`
      alter table "return_cases"
        drop column if exists "refund_account_number",
        drop column if exists "refund_account_rejected",
        drop column if exists "refund_method_consent_at",
        drop column if exists "refund_method_consent_source",
        drop column if exists "refund_method_consent_note",
        drop column if exists "refund_method_consent_by_admin_user_id";
    `);
  }
}
