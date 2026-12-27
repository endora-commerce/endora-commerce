import { Migration } from '@mikro-orm/migrations';

/**
 * #2467: positive surcharges use the system-default sales channel's
 * default_currency; free methods remain unbound. If paid legacy rows exist and
 * that currency is missing or invalid, migration stops until the operator fixes it.
 *
 * Registration is a regeneration: run
 * `pnpm --filter backend run composer:generate` and commit the result. An
 * unregistered migration does not run, and the round-trip guard fails the
 * build for it.
 *
 * This stamp orders this migration against its own module's migrations and
 * against nothing else. What puts it after another module's table is that
 * module appearing in this one's manifest `dependencies` — declare it if
 * this migration references a table it owns.
 */
export class Migration20261214T141221PaymentMethodsSurchargeCurrency extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "payment_methods" add column "currency" varchar(3) null;');
    this.addSql(`do $$
      declare denomination text;
      begin
        if exists (select 1 from "payment_methods" where "additional_price" < 0 or "additional_price"::text in ('NaN', 'Infinity', '-Infinity')) then
          raise exception 'Invalid historical payment surcharge; repair explicitly before migrating';
        end if;
        if exists (select 1 from "payment_methods" where "additional_price" > 0) then
          select "default_currency" into denomination from "sales_channels" where "system_default" = true;
          if denomination is null or denomination !~ '^[A-Z]{3}$' then
            raise exception 'Positive payment surcharges exist, but no valid currency was resolved. Configure the system-default sales channel and set its default_currency to a valid three-letter uppercase currency code, then retry the migration';
          end if;
          update "payment_methods" set "currency" = denomination where "additional_price" > 0;
        end if;
      end $$;`);
    this.addSql(`alter table "payment_methods" add constraint "payment_methods_surcharge_currency_check"
      check ("additional_price"::text not in ('NaN', 'Infinity', '-Infinity') and (
        ("additional_price" = 0 and "currency" is null) or
        ("additional_price" > 0 and "currency" is not null and "currency" ~ '^[A-Z]{3}$')));`);
  }

  override async down(): Promise<void> {
    this.addSql('alter table "payment_methods" drop constraint "payment_methods_surcharge_currency_check";');
    this.addSql('alter table "payment_methods" drop column "currency";');
  }
}
