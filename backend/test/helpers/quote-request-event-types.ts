import type { EntityManager } from '@mikro-orm/postgresql';

interface RevertibleMigration {
  down(): Promise<void>;
  getQueries(): unknown[];
}

/**
 * Deletes the quote request events whose type the event-type check `migration.down()` restores
 * does not know. `setupTestDb` empties nothing, so an event of a newer type that another file of
 * the run wrote is still there, and the narrower check would be refused because of it. The types
 * are read from the migration, so a type added later needs no change here. Call it inside the
 * test's rolled-back transaction, with an instance of the migration used for nothing else.
 */
export async function deleteEventsOlderCheckRefuses(em: EntityManager, migration: RevertibleMigration): Promise<void> {
  await migration.down();
  const known = migration
    .getQueries()
    .map((query) => /add constraint "qre_event_type_check" check \("event_type" in \(([^)]+)\)\)/.exec(String(query))?.[1])
    .find((types) => types !== undefined);
  if (known === undefined) throw new Error('This migration’s down() restores no "qre_event_type_check".');
  await em.execute(`delete from "quote_request_events" where "event_type" not in (${known})`);
}
