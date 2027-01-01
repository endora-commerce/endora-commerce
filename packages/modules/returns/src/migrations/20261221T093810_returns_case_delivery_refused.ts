import { Migration } from '@mikro-orm/migrations';

/**
 * `return_cases.delivery_refused` (issue #2787): the operator marked the case
 * *Parcel refused — never delivered*. Such goods never reached the buyer, so
 * the order's first VAT invoice leaves them off and no correction follows it;
 * once an invoice covers them, the correction says the parcel was refused.
 *
 * Every case filed before the column existed was a delivered parcel, so the
 * default `false` is the true answer for every existing row: nothing is
 * backfilled. `down()` drops the column; a mark set since is lost with it,
 * and those cases read as delivered returns again.
 */
export class Migration20261221T093810ReturnsCaseDeliveryRefused extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "return_cases"
        add column if not exists "delivery_refused" boolean not null default false;
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`
      alter table "return_cases"
        drop column if exists "delivery_refused";
    `);
  }
}
