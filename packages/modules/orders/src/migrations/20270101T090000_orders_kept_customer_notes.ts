import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3938 — whose text an order's note is, and where a customer's note goes once their account is
 * anonymized.
 *
 * An order that exists already holds a partner's reference when it was placed through the external API. Two
 * records say so: the intake's own (`order_placement_intents`, written since that API exists and never
 * pruned), and the placement's audit entry, which also covers an order whose intake record was not settled.
 * Where neither is left to say so, an external request of the same Organization that was under way when the
 * order was placed, and names no order, leaves the source unknown, unless the order's own audit entry names
 * another way in. Every other note is the customer's.
 */
export class Migration20270101T090000OrdersKeptCustomerNotes extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "orders" add column "customer_note_source" varchar(16) not null default 'customer',
        add constraint "orders_customer_note_source_check" check ("customer_note_source" in ('customer', 'partner', 'unknown'));`,
    );
    this.addSql(`
      update "orders" o set "customer_note_source" = 'partner'
       where o."customer_note" is not null
         and (exists (select 1 from "order_placement_intents" i where i."order_id" = o."id")
           or exists (
             select 1 from "audit_log_entries" a
              where a."object_type" = 'order' and a."object_id" = o."id"::text
                and a."action" = 'order.place_via_api_key'));
    `);
    this.addSql(`
      update "orders" o set "customer_note_source" = 'unknown'
       where o."customer_note" is not null and o."customer_note_source" = 'customer'
         and exists (
           select 1 from "order_placement_intents" i
            where i."organization_id" = o."organization_id" and i."order_id" is null and i."status" <> 'succeeded'
              and o."placed_at" between i."created_at" and i."updated_at" + interval '10 minutes')
         and not exists (
           select 1 from "audit_log_entries" a
            where a."object_type" = 'order' and a."object_id" = o."id"::text
              and a."action" in ('order.place', 'order.place_on_behalf'));
    `);
    this.addSql(`
      create index "orders_customer_note_account_index" on "orders" ("placed_by_customer_account_id", "id")
        where "customer_note" is not null and "customer_note_source" = 'customer';
    `);
    this.addSql(`
      create table "order_kept_customer_notes" (
        "order_id" uuid not null,
        "note" text not null,
        "order_status" varchar(64) not null,
        "order_ended_at" timestamptz not null,
        "put_away_at" timestamptz not null,
        "retention_years" smallint not null,
        constraint "order_kept_customer_notes_pkey" primary key ("order_id"),
        constraint "order_kept_customer_notes_order_id_foreign" foreign key ("order_id")
          references "orders" ("id") on update cascade on delete cascade
      );
    `);
  }

  /** A note put away goes back to its order, so that nothing is lost; a note already deleted stays deleted. */
  override async down(): Promise<void> {
    this.addSql(
      `update "orders" o set "customer_note" = k."note" from "order_kept_customer_notes" k where k."order_id" = o."id";`,
    );
    this.addSql('drop table "order_kept_customer_notes";');
    this.addSql('drop index "orders_customer_note_account_index";');
    this.addSql('alter table "orders" drop column "customer_note_source";');
  }
}
