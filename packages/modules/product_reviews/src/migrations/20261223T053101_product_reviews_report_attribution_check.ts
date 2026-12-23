import { Migration } from '@mikro-orm/migrations';

/**
 * D-187 — `product_review_reports` refuses a row that names a customer account and no organisation,
 * by the same `CHECK` every other `@CustomerScoped` table with an organisation column carries.
 *
 * Both columns are `not null` since the table was created, which refuses the same row, but only for as
 * long as neither is relaxed. The `CHECK` is the attribution rule itself, and it is what
 * `backend/test/integration/tenancy/customer-scoped-organization-completeness.test.ts` asks for.
 *
 * There is no data step: with both columns `not null`, no existing row can violate the constraint.
 */
export class Migration20261223T053101ProductReviewsReportAttributionCheck extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "product_review_reports"
        add constraint "product_review_reports_organization_attribution_chk"
        check ("customer_account_id" is null or "organization_id" is not null);
    `);
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table "product_review_reports" drop constraint if exists "product_review_reports_organization_attribution_chk";`,
    );
  }
}
