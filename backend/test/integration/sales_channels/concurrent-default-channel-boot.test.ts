import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { setupTestDb, type FirstBootTestDb } from '../../helpers/test-db.js';
import { gatedEntityManager, readBarrier, type GatedRead } from '../../helpers/boot-race.js';
import { DefaultChannelReconciler } from '@endora-commerce/platform/composition';

/**
 * Issue #2130 — the API and the worker both run the default-channel reconciler
 * at boot. On a database that has never booted, both find `sales_channels`
 * empty and both insert the default channel; before the fix the slower process
 * died on `sales_channels_code_unique` (Postgres 23505) and aborted its boot.
 *
 * Two reconcilers, each on its own EntityManager fork (so its own pooled
 * connection), race over a database of this file's own in first-boot state,
 * held at a read barrier (`helpers/boot-race.ts`) so the interleaving does not
 * depend on timing — without it this file passed over the unfixed reconciler —
 * the table is empty because nothing put a row in it (issue #115), and the
 * database is dropped on `close()`.
 */
describe('sales channels — concurrent boot default-channel reconciliation (issue #2130)', () => {
  let db: FirstBootTestDb;

  beforeAll(async () => {
    db = await setupTestDb({ firstBoot: 'default_channel_concurrent_boot' });
  });
  afterAll(async () => {
    await db.close();
  });

  async function channels(): Promise<Array<{ id: string; code: string; system_default: boolean }>> {
    return (await db.orm.em
      .fork()
      .execute(
        'select "id"::text as "id", "code", "system_default" from "sales_channels" order by "code"',
      )) as Array<{ id: string; code: string; system_default: boolean }>;
  }

  it('two reconcilers racing on an empty table both resolve to the one default channel', async () => {
    expect(await channels()).toEqual([]);

    // Each reconciler's first read of the table waits for the other's, so both
    // have found it empty before either inserts. The `seen` set is per process,
    // shared by every fork that process's factory makes.
    const barrier = readBarrier();
    const keyOf = (method: GatedRead): string | null =>
      method === 'find' ? 'sales_channels' : null;
    const bootingProcess = (): (() => EntityManager) => {
      const seen = new Set<string>();
      return () => gatedEntityManager(db.orm.em.fork(), barrier, keyOf, seen);
    };
    const api = new DefaultChannelReconciler(bootingProcess());
    const worker = new DefaultChannelReconciler(bootingProcess());
    const [a, b] = await Promise.allSettled([api.run(), worker.run()]);

    expect(a.status, a.status === 'rejected' ? String(a.reason) : '').toBe('fulfilled');
    expect(b.status, b.status === 'rejected' ? String(b.reason) : '').toBe('fulfilled');

    const rows = await channels();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.system_default).toBe(true);

    // One process inserted it; the other found it there and reports it.
    if (a.status === 'fulfilled' && b.status === 'fulfilled') {
      expect([a.value.action, b.value.action].sort()).toEqual(['inserted', 'no_change']);
      expect(a.value.systemDefault?.id).toBe(rows[0]!.id);
      expect(b.value.systemDefault?.id).toBe(rows[0]!.id);
    }
  });
});
