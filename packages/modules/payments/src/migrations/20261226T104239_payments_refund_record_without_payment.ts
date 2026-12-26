import { Migration } from '@mikro-orm/migrations';

/**
 * `payment_refund_records.payment_id` may be empty (issue #2903): a refund the
 * platform asks of a gateway for an order that has no payment row is recorded
 * too, so its retry is recognised instead of asking the gateway as if for the
 * first time. `order_id` names its order, so it is counted once the order has
 * a paid payment.
 *
 * `down()` deletes those records, which an older version cannot hold.
 */
export class Migration20261226T104239PaymentsRefundRecordWithoutPayment extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "payment_refund_records" alter column "payment_id" drop not null, add column "order_id" uuid null;`);
    this.addSql(`
      update "payment_refund_records" r set "order_id" = p."order_id" from "payments" p where p."id" = r."payment_id";
    `);
    this.addSql(`alter table "payment_refund_records" alter column "order_id" set not null;`);
    this.addSql(`create index "payment_refund_records_order_id_index" on "payment_refund_records" ("order_id");`);
  }

  override async down(): Promise<void> {
    this.addSql(`delete from "payment_refund_records" where "payment_id" is null;`);
    this.addSql(`alter table "payment_refund_records" alter column "payment_id" set not null, drop column "order_id";`);
  }
}
