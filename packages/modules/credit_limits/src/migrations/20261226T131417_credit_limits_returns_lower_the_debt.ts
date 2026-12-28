import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3377 — a return of an order bought on a credit limit first lowers what
 * is owed for the order, and only the rest raises the limit. The row of the case
 * records both, so a repeated settlement does neither twice.
 *
 * Every existing row raised the limit by its whole amount.
 */
export class Migration20261226T131417CreditLimitsReturnsLowerTheDebt extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "credit_limit_return_topups"
        add column "resolution" varchar(8) not null default 'credit',
        add column "reservation_id" uuid null,
        add column "reservation_lowered" numeric(14,2) not null default 0,
        add column "limit_raised" numeric(14,2) not null default 0;
    `);
    this.addSql(`update "credit_limit_return_topups" set "limit_raised" = "amount";`);
    this.addSql(`
      alter table "credit_limit_return_topups"
        alter column "resolution" drop default,
        alter column "reservation_lowered" drop default,
        alter column "limit_raised" drop default,
        add constraint "credit_limit_return_topups_resolution_check" check ("resolution" in ('credit', 'refund')),
        add constraint "credit_limit_return_topups_parts_check"
          check ("reservation_lowered" >= 0 and "limit_raised" >= 0 and "reservation_lowered" + "limit_raised" <= "amount"),
        add constraint "credit_limit_return_topups_reservation_fk"
          foreign key ("reservation_id") references "credit_limit_reservations" ("id") on delete set null;
    `);
  }

  override async down(): Promise<void> {
    // A case that lowered a debt raised no limit by that part: the older code would read its row as a credit.
    this.addSql(`
      alter table "credit_limit_return_topups"
        drop column "resolution",
        drop column "reservation_id",
        drop column "reservation_lowered",
        drop column "limit_raised";
    `);
  }
}
