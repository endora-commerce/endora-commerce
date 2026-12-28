import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #905 — the deadline to reimburse a consumer's withdrawal. Its dates have
 * been on `return_cases` since `20261108T023047`, unused; this adds what an
 * operator states about them: why the withdrawal counts as received earlier, and
 * that a case is outside the deadline.
 *
 * For the returns still open, the goods and the proof of sending are read from
 * the shipments. A received return without a received shipment does not say when
 * its goods came: its last change stands in, and only the presence is judged.
 *
 * `withdrawn_before_completion` is false on every earlier case: a return could not
 * be filed before its order was completed. The erasure of an account now clears
 * the consent note too, so the cases erased before lose theirs here. An excluded
 * case may have no reason: the erasure clears it, and rolling back keeps that.
 */
export class Migration20261227T193000ReturnsReimbursementDeadline extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "return_cases"
        add column if not exists "withdrawal_received_note" text null,
        add column if not exists "reimbursement_excluded_at" timestamptz null,
        add column if not exists "reimbursement_excluded_reason" text null,
        add column if not exists "reimbursement_excluded_by_admin_user_id" uuid null,
        add column if not exists "withdrawn_before_completion" boolean not null default false;
    `);
    this.addSql(`
      alter table "return_cases"
        add constraint "return_cases_reimbursement_excluded_check"
        check ("reimbursement_excluded_reason" is null or "reimbursement_excluded_at" is not null);
    `);
    this.addSql(`
      update "return_cases" c set
        "return_proof_at" = coalesce(c."return_proof_at", (
          select min(s."created_at") from "return_shipments" s
           where s."return_case_id" = c."id" and s."direction" = 'inbound' and s."external_reference" is not null)),
        "goods_received_at" = coalesce(c."goods_received_at", (
          select min(s."updated_at") from "return_shipments" s
           where s."return_case_id" = c."id" and s."direction" = 'inbound' and s."status" = 'received'),
          case when c."status_code" = 'received' then c."updated_at" end)
       where c."kind" = 'return' and c."resolution_type" is null and c."closed_at" is null;
    `);
    this.addSql(`
      update "return_cases" set "alternative_consent_note" = null
       where "personal_data_erased_at" is not null and "alternative_consent_note" is not null;
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "return_cases" drop constraint if exists "return_cases_reimbursement_excluded_check";`);
    this.addSql(`
      alter table "return_cases"
        drop column if exists "withdrawn_before_completion",
        drop column if exists "reimbursement_excluded_by_admin_user_id",
        drop column if exists "reimbursement_excluded_reason",
        drop column if exists "reimbursement_excluded_at",
        drop column if exists "withdrawal_received_note";
    `);
  }
}
