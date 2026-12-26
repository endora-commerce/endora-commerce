import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { setupTestDb, type FirstBootTestDb } from '../../helpers/test-db.js';
import { secondWhileFirstIsOpen } from '../../helpers/boot-race.js';
import { ReturnsSeeder } from '../../../../packages/modules/returns/src/backend/services/returns-seeder.js';

/**
 * Issue #3200 — the server and the worker both restore the default statuses and reasons of an empty
 * table at boot. `return_reasons` has no unique key, so without the lock its reasons were written
 * twice, and the later process stopped on the statuses' key.
 */
describe('returns — concurrent boot seed', () => {
  let db: FirstBootTestDb;

  beforeAll(async () => {
    db = await setupTestDb({ firstBoot: 'returns_concurrent_boot' });
    const em = db.orm.em.fork();
    for (const table of ['return_status_transitions', 'return_statuses', 'return_reasons']) await em.execute(`delete from "${table}"`);
  });
  afterAll(async () => {
    await db.close();
  });

  it('writes each status, transition and reason once, and neither process stops', async () => {
    await secondWhileFirstIsOpen(db.orm.em, (em: EntityManager) => new ReturnsSeeder(() => em).ensureDefaults());

    const [row] = await db.orm.em.fork().execute<Array<Record<string, number>>>(
      `select (select count(*)::int from "return_statuses") as "statuses",
              (select count(*)::int from "return_status_transitions") as "transitions",
              (select count(*)::int from "return_reasons") as "reasons"`,
    );
    expect(row).toEqual({ statuses: 7, transitions: 9, reasons: 6 });
  });
});
