import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #2787 (PR 3) — the debit notes ("nota księgowa") damages withheld on
 * a return are documented by. Outside VAT, so a separate aggregate rather than
 * an invoice kind: it never reaches an invoice list, a ledger or e-invoicing.
 *
 * `debit_notes` freezes what the PDF is drawn from at issue: the number, the
 * order and its business id, the return case and its RMA number, the day of
 * the set-off, the seller and the buyer, and the numbers of the order's VAT
 * invoice and the case's correction when they existed. `return_case_id` is
 * unique: it is the idempotency key, one note per case. Neither it nor
 * `order_id` has a foreign key — `returns` is a non-binding edge, and the
 * `invoices` table has none to `orders` either. A note has no Organization
 * column: it follows its order (`@TransitivelyScoped('Order', 'orderId')`).
 *
 * `debit_note_lines`: one per order line that withheld damages, its name
 * written in the document's language at issue, its amount above 0, deleted
 * with its note.
 *
 * The number series `debit_note` lives in `invoice_number_counters`, whose
 * `kind` has no CHECK. `down()` drops both tables and those counters: the
 * notes issued since, and their numbers, are lost with them.
 */
export class Migration20261221T135630InvoicesDebitNotes extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "debit_notes" (
        "id" uuid not null,
        "number" varchar(64) not null,
        "order_id" uuid not null,
        "order_number" varchar(64) null,
        "return_case_id" uuid not null,
        "return_reference" varchar(64) null,
        "sales_channel_id" uuid null,
        "issued_at" timestamptz not null,
        "settled_on" date not null,
        "currency" varchar(3) not null,
        "total" numeric(14,2) not null,
        "seller_snapshot" jsonb not null,
        "buyer_snapshot" jsonb not null,
        "invoice_id" uuid null,
        "invoice_number" varchar(64) null,
        "correction_id" uuid null,
        "correction_number" varchar(64) null,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        constraint "debit_notes_pkey" primary key ("id"),
        constraint "debit_notes_number_unique" unique ("number"),
        constraint "debit_notes_return_case_id_unique" unique ("return_case_id"),
        constraint "debit_notes_total_check" check ("total" > 0)
      );
    `);
    this.addSql(`create index if not exists "debit_notes_order_id_index" on "debit_notes" ("order_id");`);
    this.addSql(`create index if not exists "debit_notes_issued_at_index" on "debit_notes" ("issued_at", "id");`);
    this.addSql(`
      create table if not exists "debit_note_lines" (
        "id" uuid not null,
        "debit_note_id" uuid not null,
        "ordinal" int not null,
        "order_item_id" uuid null,
        "name" varchar(512) not null,
        "amount" numeric(14,2) not null,
        constraint "debit_note_lines_pkey" primary key ("id"),
        constraint "debit_note_lines_debit_note_id_foreign" foreign key ("debit_note_id")
          references "debit_notes" ("id") on delete cascade,
        constraint "debit_note_lines_amount_check" check ("amount" > 0)
      );
    `);
    this.addSql(`create index if not exists "debit_note_lines_debit_note_id_index" on "debit_note_lines" ("debit_note_id", "ordinal");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "debit_note_lines";`);
    this.addSql(`drop table if exists "debit_notes";`);
    this.addSql(`delete from "invoice_number_counters" where "kind" = 'debit_note';`);
  }
}
