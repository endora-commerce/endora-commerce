import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ReturnsSeeder } from '../../../../packages/modules/returns/src/backend/services/returns-seeder.js';
import { ReturnReason, ReturnStatus, ReturnStatusTransition } from '../../helpers/package-entities.js';
import { DEFAULT_RETURN_STATUSES } from '../../../../packages/modules/returns/src/backend/domain/return-status-graph.js';

/**
 * Feature 046 (T017) — idempotent default seeder.
 */
describe('returns — seeder', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('restores the default status graph + reasons when wiped, and is idempotent', async () => {
    // In a transaction rolled back at the end, so the rows removed here are
    // never missing for another file. Every status, transition and reason goes,
    // not only the defaults: the seeder adds only to an empty table, and another
    // file may have left a status of its own (issue #2813).
    const em = h.em().fork();
    await em.begin();
    try {
      const leftover = { ...DEFAULT_RETURN_STATUSES[0]!, code: 'left_by_another_file', isInitial: false, isSystem: false };
      await em.persist(em.create(ReturnStatus, leftover)).flush();
      em.clear();

      for (const table of ['return_status_transitions', 'return_statuses', 'return_reasons']) {
        const ids = (await em.execute<Array<{ id: string }>>(`select "id" from "${table}"`)).map((r) => r.id);
        if (ids.length > 0) await em.execute(`delete from "${table}" where "id" in (${ids.map(() => '?').join(', ')})`, ids);
      }

      const seeder = new ReturnsSeeder(() => em);
      const counts = async () => ({
        statuses: await em.count(ReturnStatus, {}),
        transitions: await em.count(ReturnStatusTransition, {}),
        reasons: await em.count(ReturnReason, {}),
      });
      await seeder.ensureDefaults();
      expect(await counts()).toEqual({ statuses: 7, transitions: 9, reasons: 6 });

      // Second run is a no-op (counts unchanged — no duplicates).
      await seeder.ensureDefaults();
      expect(await counts()).toEqual({ statuses: 7, transitions: 9, reasons: 6 });
    } finally {
      await em.rollback();
    }
  });
});
