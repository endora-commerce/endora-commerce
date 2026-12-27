import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * The database's clock, now. Whether a price list is in force is decided by it when a price is
 * resolved (`book-pricing.ts`), so whatever sets a list's status asks it too: a server whose clock
 * runs ahead would call a list started that prices nothing yet (issue #3366).
 */
export async function databaseClock(em: EntityManager): Promise<Date> {
  const [row] = await em.execute<Array<{ now: Date | string }>>(`select clock_timestamp() as "now"`);
  return new Date(row!.now);
}
