import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3558 — `qre_event_type_check` gains `variant-completed`: an operator set the variant of a
 * quote line stored without one.
 *
 * The widened check is re-added `not valid`, as in `20261216T084045`: it accepts everything the old
 * one did, and validating would scan a table that grows with every action on a quote under an
 * exclusive lock. `down()` fails while such an event exists.
 */
const EVENT_TYPES_BEFORE = `'created','submitted','modified','approved','canceled','expired',
  'completed','customer-accepted-revision','customer-rejected-revision',
  're-submitted','note-added','pdf-sent','custom-field-carry-skipped','shared',
  'parties-changed','parties-filled','superseded'`;

export class Migration20261227T191200QuoteRequestsVariantCompletedEvent extends Migration {
  override async up(): Promise<void> {
    this.addSql(`set local lock_timeout = '3s';`);
    this.addSql(`
      alter table "quote_request_events"
        drop constraint "qre_event_type_check",
        add constraint "qre_event_type_check"
          check ("event_type" in (${EVENT_TYPES_BEFORE}, 'variant-completed')) not valid;
    `);
    this.addSql(`set local lock_timeout to default;`);
  }

  override async down(): Promise<void> {
    this.addSql(`set local lock_timeout = '3s';`);
    this.addSql(`
      alter table "quote_request_events"
        drop constraint "qre_event_type_check",
        add constraint "qre_event_type_check" check ("event_type" in (${EVENT_TYPES_BEFORE}));
    `);
    this.addSql(`set local lock_timeout to default;`);
  }
}
