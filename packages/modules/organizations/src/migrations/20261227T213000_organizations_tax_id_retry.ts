import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #1878 — a tax-ID lookup the registry did not answer is repeated.
 *
 * Of the Organizations whose last lookup went unanswered before the upgrade,
 * only those still pending verification with a lookup from the last 30 days are
 * scheduled: an older one may be on hold on purpose, and an answer now could
 * approve it without anybody looking. A lookup that had no registry client to
 * ask is not one that went unanswered. Their time limit counts from the upgrade.
 */
export class Migration20261227T213000OrganizationsTaxIdRetry extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "organizations"
        add column "tax_id_retry_at" timestamptz null,
        add column "tax_id_retry_attempts" int not null default 0,
        add column "tax_id_retry_since" timestamptz null;
    `);
    this.addSql(`
      create index "organizations_tax_id_retry_at_index" on "organizations" ("tax_id_retry_at")
        where "tax_id_retry_at" is not null;
    `);
    this.addSql(`
      update "organizations"
         set "tax_id_retry_at" = now(), "tax_id_retry_since" = now()
       where "status" = 'pending_verification'
         and "vat_validation_outcome" = 'deferred'
         and "vat_validated_at" >= now() - interval '30 days'
         and "tax_id" is not null
         and "deleted_at" is null
         and (select v."error_kind" from "organization_tax_id_validations" v
               where v."organization_id" = "organizations"."id"
               order by v."created_at" desc limit 1) is distinct from 'provider_not_wired';
    `);
    this.addSql(
      `alter table "organization_tax_id_validations" drop constraint if exists "organization_tax_id_validations_origin_check";`,
    );
    this.addSql(`
      alter table "organization_tax_id_validations"
        add constraint "organization_tax_id_validations_origin_check"
        check ("origin" in ('admin', 'registration', 'retry')) not valid;
    `);
    this.addSql(
      `alter table "organization_tax_id_validations" validate constraint "organization_tax_id_validations_origin_check";`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`delete from "organization_tax_id_validations" where "origin" = 'retry';`);
    this.addSql(
      `alter table "organization_tax_id_validations" drop constraint if exists "organization_tax_id_validations_origin_check";`,
    );
    this.addSql(`
      alter table "organization_tax_id_validations"
        add constraint "organization_tax_id_validations_origin_check"
        check ("origin" in ('admin', 'registration'));
    `);
    this.addSql(`
      alter table "organizations"
        drop column if exists "tax_id_retry_since",
        drop column if exists "tax_id_retry_attempts",
        drop column if exists "tax_id_retry_at";
    `);
  }
}
