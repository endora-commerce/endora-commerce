import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3952 — what an operator gave back another way of an order that was marked as paid by hand and
 * then paid through the gateway. No sum is stored. The reference is checked at commit, as those of the
 * order's other child tables.
 */
export class Migration20270101T134500OrdersExtraPaymentReturns extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "order_extra_payment_returns" (
        "id" uuid not null,
        "order_id" uuid not null,
        "payment_id" uuid not null,
        "returned_on" date not null,
        "recorded_by_admin_user_id" uuid null,
        "created_at" timestamptz not null default now(),
        "withdrawn_at" timestamptz null,
        "withdrawn_by_admin_user_id" uuid null,
        constraint "order_extra_payment_returns_pkey" primary key ("id"),
        constraint "order_extra_payment_returns_order_id_foreign" foreign key ("order_id")
          references "orders" ("id") on update cascade on delete cascade deferrable initially deferred
      );
    `);
    this.addSql(`
      create index if not exists "order_extra_payment_returns_order_id_index"
        on "order_extra_payment_returns" ("order_id");
    `);
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "order_extra_payment_returns";');
  }
}
