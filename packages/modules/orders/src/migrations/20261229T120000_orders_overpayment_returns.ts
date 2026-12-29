import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3765 — what an operator gave back of a payment that took more than an order's returns had
 * left to pay. The reference is checked at commit, as those of the order's other child tables.
 */
export class Migration20261229T120000OrdersOverpaymentReturns extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "order_overpayment_returns" (
        "id" uuid not null,
        "order_id" uuid not null,
        "amount" numeric(14,2) not null check ("amount" > 0),
        "returned_on" date not null,
        "recorded_by_admin_user_id" uuid null,
        "created_at" timestamptz not null default now(),
        "withdrawn_at" timestamptz null,
        "withdrawn_by_admin_user_id" uuid null,
        constraint "order_overpayment_returns_pkey" primary key ("id"),
        constraint "order_overpayment_returns_order_id_foreign" foreign key ("order_id")
          references "orders" ("id") on update cascade on delete cascade deferrable initially deferred
      );
    `);
    this.addSql(`
      create index if not exists "order_overpayment_returns_order_id_index"
        on "order_overpayment_returns" ("order_id");
    `);
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "order_overpayment_returns";');
  }
}
