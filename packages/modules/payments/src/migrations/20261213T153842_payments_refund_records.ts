import { Migration } from '@mikro-orm/migrations';

/**
 * `payment_refund_records` — one row per idempotency key of a gateway refund
 * (issue #1630), mapped by `PaymentRefundRecord`.
 *
 * `PaymentRefundProvider` writes the row as `pending` before it calls the
 * gateway, with the payment row locked, and stores the gateway's answer on it
 * afterwards. The rows are what cap a refund at what the payment can still
 * refund before the gateway has reported the earlier ones, and what lets a
 * retried return settlement replay a refund already made instead of asking for
 * it again.
 *
 * The unique key is the idempotency key: one refund per key, whatever payment
 * it was claimed against. The foreign key cascades, so a payment row deleted
 * takes its refund records with it.
 */
export class Migration20261213T153842PaymentsRefundRecords extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "payment_refund_records" (
        "id" uuid not null,
        "payment_id" uuid not null,
        "idempotency_key" varchar(255) not null,
        "amount" numeric(14,2) not null,
        "currency" varchar(3) not null,
        "state" varchar(32) not null,
        "result" jsonb null,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        constraint "payment_refund_records_pkey" primary key ("id"),
        constraint "payment_refund_records_idempotency_key_unique" unique ("idempotency_key"),
        constraint "payment_refund_records_payment_id_foreign"
          foreign key ("payment_id") references "payments" ("id") on delete cascade
      );
    `);
    this.addSql(
      `create index "payment_refund_records_payment_id_index" on "payment_refund_records" ("payment_id");`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "payment_refund_records";`);
  }
}
