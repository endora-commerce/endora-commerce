import { Migration } from '@mikro-orm/migrations';

/**
 * Validates the four checks `crm_quote_led_mode` added `not valid`
 * (`specs/203-quote-led-crm/` data-model.md §4): the widened closing kind, stage kind and
 * transition cause, and the history row's trigger check. Every existing row already holds them
 * (the narrower sets they replace, no trigger), so this only records that the database checked.
 *
 * **Transactional, unlike data-model §4's plan.** The platform's migrator runs every pending
 * migration in one master transaction (`allOrNothing`), and MikroORM runs a non-transactional
 * migration on another pooled connection, outside it: there the previous migration's work is
 * not committed yet, so on a fresh database the statement fails (the tables do not exist for
 * it) and on an existing one it waits for locks its own run holds. Inside the transaction the
 * scan runs under the lock the previous step already holds.
 *
 * `down()` has nothing to revert: validation changes no data and no definition.
 */
export class Migration20261208T130313CrmQuoteLedModeValidate extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "crm_opportunities" validate constraint "crm_opportunities_closed_kind_check";`);
    this.addSql(`alter table "crm_opportunity_statuses" validate constraint "crm_opportunity_statuses_kind_check";`);
    this.addSql(
      `alter table "crm_opportunity_status_history" validate constraint "crm_opportunity_status_history_cause_check";`,
    );
    this.addSql(
      `alter table "crm_opportunity_status_history" validate constraint "crm_opportunity_status_history_trigger_check";`,
    );
  }

  override async down(): Promise<void> {
    // Nothing to revert.
  }
}
