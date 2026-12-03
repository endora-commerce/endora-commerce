import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestDb, type FirstBootTestDb } from '../../helpers/test-db.js';
import { gatedEntityManager, readBarrier, type GatedRead } from '../../helpers/boot-race.js';
import { WarehouseChannelReconciler } from '../../../../packages/modules/inventory/src/backend/services/warehouse-channel-reconciler.js';

/**
 * Issue #2130 — the API and the worker both run the warehouse↔channel
 * reconciler at boot. On a database that has never booted, the default channel
 * the kernel has just created has no warehouse yet, both processes find it
 * unassigned and both insert the default assignment; before the fix the slower
 * process died on `wca_unique_pair` (Postgres 23505) and aborted its boot.
 *
 * Two reconcilers, each on its own EntityManager fork (so its own pooled
 * connection) and held at a read barrier (`helpers/boot-race.ts`) so the
 * interleaving does not depend on timing, race over a database of this file's
 * own in first-boot state holding one channel and no assignment — the state
 * the kernel's default channel reconciler leaves behind on a first boot.
 */
describe('inventory — concurrent boot warehouse-channel reconciliation (issue #2130)', () => {
  let db: FirstBootTestDb;
  const channelId = randomUUID();

  beforeAll(async () => {
    db = await setupTestDb({ firstBoot: 'inventory_concurrent_boot' });
    await db.orm.em.fork().execute(
      `insert into "sales_channels"
         ("id","code","name","default_language","default_currency","languages","currencies",
          "system_default","created_at","updated_at")
       values (?, 'default', '{"en-US":"Default"}'::jsonb, 'en-US', 'EUR',
               '["en-US"]'::jsonb, '["EUR"]'::jsonb, true, now(), now())`,
      [channelId],
    );
  });
  afterAll(async () => {
    await db.close();
  });

  async function assignments(): Promise<Array<{ warehouse_id: string; is_default: boolean }>> {
    return (await db.orm.em.fork().execute(
      `select "warehouse_id"::text as "warehouse_id", "is_default"
         from "warehouse_channel_assignments" where "sales_channel_id" = ?`,
      [channelId],
    )) as Array<{ warehouse_id: string; is_default: boolean }>;
  }

  it('two reconcilers racing to assign the same channel both resolve, one default assignment', async () => {
    expect(await assignments()).toEqual([]);

    // Each reconciler's read of the channel's assignments waits for the
    // other's, so both have found none before either inserts.
    const barrier = readBarrier();
    const keyOf = (method: GatedRead, args: unknown[]): string | null => {
      const channel = (args[1] as { salesChannelId?: unknown } | undefined)?.salesChannelId;
      return method === 'find' && typeof channel === 'string' ? channel : null;
    };
    const [a, b] = await Promise.allSettled([
      new WarehouseChannelReconciler(gatedEntityManager(db.orm.em.fork(), barrier, keyOf)).run(),
      new WarehouseChannelReconciler(gatedEntityManager(db.orm.em.fork(), barrier, keyOf)).run(),
    ]);

    expect(a.status, a.status === 'rejected' ? String(a.reason) : '').toBe('fulfilled');
    expect(b.status, b.status === 'rejected' ? String(b.reason) : '').toBe('fulfilled');

    const rows = await assignments();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.is_default).toBe(true);

    if (a.status === 'fulfilled' && b.status === 'fulfilled') {
      expect(a.value.assignmentsCreated + b.value.assignmentsCreated).toBe(1);
    }
  });
});
