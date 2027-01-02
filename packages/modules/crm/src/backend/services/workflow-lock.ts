import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * Writes to the Opportunity workflow — statuses, transitions, mappings — take turns: each holds
 * this transaction-level advisory lock from its first statement to its commit.
 *
 * A write is checked by reading the statuses and the transitions back, in two statements. Without
 * the turn, a write committed between the two (the quote-led defaults are seeded in the
 * background, when the mode is switched on) shows transitions to statuses the first read did not
 * see, and a correct request is refused. Two writes at once could also each pass their own check
 * and together leave a transition to a deleted status: no foreign key holds the two tables.
 */
export async function lockCrmWorkflow(em: Pick<EntityManager, 'execute'>): Promise<void> {
  await em.execute(`select pg_advisory_xact_lock(hashtext('crm.workflow'))`);
}
