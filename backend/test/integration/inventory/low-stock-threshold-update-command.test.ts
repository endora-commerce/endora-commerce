import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CommandBus } from '../../../src/commands/index.js';
import { makeLowStockThresholdUpdateCommand } from '../../../../packages/modules/inventory/src/backend/commands/low-stock-threshold-update.command.js';
import { InventoryThreshold } from '../../../../packages/modules/inventory/src/backend/entities/inventory-threshold.entity.js';
import { AuditLogEntry, type AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * Issue #1973 — `low_stock_threshold.update` is a Command (Principle XIII).
 *
 * The service used to `em.flush()` the global and per-product rows and then
 * write the entry with a separate `auditLog.record`, so the change and its
 * entry committed apart and command hooks never saw the write. Now the write
 * and exactly one entry share the bus's transaction, and a refused Command
 * leaves neither.
 */
describe('low_stock_threshold.update — one Command [real DB]', () => {
  let h: BackendServerHandle;
  const adminCookie = { b2b_session: 'stub-admin-session' };

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const entries = () =>
    h.em().fork().find(AuditLogEntry, { action: 'low_stock_threshold.update' }, { orderBy: { actedAt: 'asc' } });
  const globalRow = () =>
    h.em().fork().findOne(InventoryThreshold, { scopeKind: 'global', scopeId: null });

  it('commits the write and exactly one entry, in the shape the hand audit wrote', async () => {
    const before = (await entries()).length;

    const res = await h.app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/inventory/thresholds',
      payload: {
        global: { high: 197, medium: 73, low: 3 },
        perProduct: [{ productId: SEED_PRODUCT_101_ID, low: 2 }],
      },
      cookies: adminCookie,
    });
    expect(res.statusCode).toBe(200);

    const row = await globalRow();
    expect(row).toMatchObject({ thresholdHigh: 197, thresholdMedium: 73, thresholdLow: 3 });
    const after = await entries();
    expect(after).toHaveLength(before + 1);
    const entry = after[after.length - 1]!;
    expect(entry).toMatchObject({
      objectType: 'low_stock_threshold',
      objectId: 'global',
      stateAfter: { global: { high: 197, medium: 73, low: 3 }, perProductCount: 1 },
    });
    // SQL NULL, which the ORM hydrates as `undefined` — as the hand audit left it.
    expect(entry.stateBefore ?? null).toBeNull();
    expect(entry.actorAdminUserId).toBeTruthy();
  });

  it('leaves neither the write nor an entry when the Command is refused', async () => {
    const rowBefore = await globalRow();
    const highBefore = rowBefore?.thresholdHigh ?? null;
    const countBefore = (await entries()).length;

    const refusing = Object.assign(Object.create(h.auditLogService) as AuditPort, {
      recordWithin: () => {
        throw new Error('audit write refused');
      },
    });
    const bus = new CommandBus(h.orm, refusing, h.eventBus);

    await expect(
      withSystemScope('issue #1973 test — refused threshold write', () =>
        bus.run(makeLowStockThresholdUpdateCommand({ global: { high: 19731973 } })),
      ),
    ).rejects.toThrow('audit write refused');

    expect((await globalRow())?.thresholdHigh ?? null).toBe(highBefore);
    expect(await entries()).toHaveLength(countBefore);
  });

  it('refuses an unknown product with a 404 and writes neither', async () => {
    const highBefore = (await globalRow())?.thresholdHigh ?? null;
    const countBefore = (await entries()).length;

    const res = await h.app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/inventory/thresholds',
      payload: {
        global: { high: 1973 },
        perProduct: [{ productId: '00000000-0000-4000-8000-000000197399', low: 1 }],
      },
      cookies: adminCookie,
    });
    expect(res.statusCode).toBe(404);
    expect((await globalRow())?.thresholdHigh ?? null).toBe(highBefore);
    expect(await entries()).toHaveLength(countBefore);
  });
});
