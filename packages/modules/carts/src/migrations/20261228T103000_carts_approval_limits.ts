import { Migration } from '@mikro-orm/migrations';

/**
 * `cart_approval_limits` — up to what net value an Organization's carts need no
 * approval (`specs/225-cart-approval-limit/`). One row per Organization; none, no
 * limit. The table starts empty, so no cart is judged differently until a limit is
 * set.
 */
export class Migration20261228T103000CartsApprovalLimits extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "cart_approval_limits" (
        "id" uuid not null,
        "organization_id" uuid not null,
        "amount" numeric(14,2) not null,
        "currency" varchar(3) not null,
        "set_by_customer_account_id" uuid null,
        "set_by_admin_user_id" uuid null,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        constraint "cart_approval_limits_pkey" primary key ("id"),
        constraint "cart_approval_limits_amount_check" check ("amount" > 0),
        constraint "cart_approval_limits_organization_fk" foreign key ("organization_id")
          references "organizations" ("id") on delete cascade
      );
    `);
    this.addSql(
      'create unique index "cart_approval_limits_organization_id_unique" on "cart_approval_limits" ("organization_id");',
    );
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "cart_approval_limits";');
  }
}
