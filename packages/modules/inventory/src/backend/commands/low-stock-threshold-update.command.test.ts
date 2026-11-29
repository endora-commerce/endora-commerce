import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { InventoryThreshold } from '../entities/inventory-threshold.entity.js';
import {
  LOW_STOCK_THRESHOLD_UPDATE_ACTION,
  makeLowStockThresholdUpdateCommand,
  type LowStockThresholdUpdateInput,
} from './low-stock-threshold-update.command.js';

/**
 * `low_stock_threshold.update` (issue #1973) — the global and per-product
 * display-band thresholds, written as one Command. The entry keeps the shape
 * the hand-written `auditLog.record` used to write: `objectType`
 * `low_stock_threshold`, `objectId` `global`, `stateBefore` null and
 * `stateAfter` `{ global?, perProductCount? }`. `InventoryThreshold` is a
 * `@GlobalEntity` setting, so the triple's values may be recorded
 * (`audit-state.md` §5).
 */

const PRODUCT = '00000000-0000-4000-8000-000000197301';

function harness(options: { failAudit?: boolean } = {}) {
  const rows: InventoryThreshold[] = [];
  const committed: InventoryThreshold[] = [];
  let pending: InventoryThreshold[] = [];
  const matches = (row: InventoryThreshold, where: Partial<InventoryThreshold>) =>
    row.scopeKind === where.scopeKind && (row.scopeId ?? null) === (where.scopeId ?? null);
  const em = {
    async findOne(_entity: unknown, where: Partial<InventoryThreshold>) {
      return [...rows, ...pending].find((row) => matches(row, where)) ?? null;
    },
    create(_entity: unknown, data: Partial<InventoryThreshold>) {
      return { thresholdHigh: null, thresholdMedium: null, thresholdLow: null, ...data } as InventoryThreshold;
    },
    persist(row: InventoryThreshold) {
      pending.push(row);
    },
    async flush() {
      rows.push(...pending);
      pending = [];
    },
    async transactional<T>(cb: (em: EntityManager) => Promise<T>): Promise<T> {
      const result = await cb(em as unknown as EntityManager);
      committed.splice(0, committed.length, ...rows.map((row) => ({ ...row })));
      return result;
    },
  };
  const audits: Array<Record<string, unknown>> = [];
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      if (options.failAudit) throw new Error('audit write refused');
      audits.push(input);
      return {} as never;
    },
    record() {
      throw new Error('a Command never records its audit entry by hand');
    },
  } as unknown as AuditPort;
  const bus = new CommandBus(
    { em: { fork: () => em } } as unknown as MikroORM,
    audit,
    new EventBus<Record<string, EventBase>>(),
  );
  const run = (input: LowStockThresholdUpdateInput) =>
    withSystemScope('inventory unit test: low_stock_threshold.update', () =>
      bus.run(makeLowStockThresholdUpdateCommand(input)),
    );
  return { rows, committed, audits, run };
}

describe('low_stock_threshold.update (#1973)', () => {
  it('creates the global row and records one entry in the shape the hand audit wrote', async () => {
    const h = harness();
    await h.run({ global: { high: 200, medium: 50, low: 5 } });

    expect(h.rows).toEqual([
      expect.objectContaining({
        scopeKind: 'global',
        scopeId: null,
        thresholdHigh: 200,
        thresholdMedium: 50,
        thresholdLow: 5,
      }),
    ]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: LOW_STOCK_THRESHOLD_UPDATE_ACTION,
      objectType: 'low_stock_threshold',
      objectId: 'global',
      stateBefore: null,
      stateAfter: { global: { high: 200, medium: 50, low: 5 } },
    });
    expect(LOW_STOCK_THRESHOLD_UPDATE_ACTION).toBe('low_stock_threshold.update');
  });

  it('updates only the patched fields of an existing per-product row and counts the products', async () => {
    const h = harness();
    await h.run({ perProduct: [{ productId: PRODUCT, high: 9, medium: 4, low: 1 }] });
    await h.run({ perProduct: [{ productId: PRODUCT, low: 2 }] });

    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({
      scopeKind: 'product',
      scopeId: PRODUCT,
      thresholdHigh: 9,
      thresholdMedium: 4,
      thresholdLow: 2,
    });
    expect(h.audits).toHaveLength(2);
    expect(h.audits[1]).toMatchObject({ stateBefore: null, stateAfter: { perProductCount: 1 } });
    expect(Object.keys(h.audits[1]!['stateAfter'] as object)).toEqual(['perProductCount']);
  });

  it('records both halves of a mixed patch in a single entry', async () => {
    const h = harness();
    await h.run({
      global: { low: 3 },
      perProduct: [{ productId: PRODUCT, low: 1 }],
    });
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      stateAfter: { global: { low: 3 }, perProductCount: 1 },
    });
  });

  it('commits neither the write nor an entry when the audit write is refused', async () => {
    const h = harness({ failAudit: true });
    await expect(h.run({ global: { high: 1 } })).rejects.toThrow('audit write refused');
    expect(h.committed).toEqual([]);
    expect(h.audits).toEqual([]);
  });
});
