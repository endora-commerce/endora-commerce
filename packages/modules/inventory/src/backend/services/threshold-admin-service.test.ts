import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CatalogCategoryCommandPort,
  CatalogCategoryReadPort,
  CatalogProductReadPort,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { ThresholdAdminService } from './threshold-admin-service.js';
import { NO_PRODUCT_PREDICATE } from './admin-product-visibility.js';

/**
 * Issue #1973 — the module's own half of a threshold patch runs as one
 * `low_stock_threshold.update` Command; the service writes nothing itself and
 * records no audit entry by hand. The per-category half stays `catalog`'s.
 */

const PRODUCT = '00000000-0000-4000-8000-000000197311';
const CATEGORY = '00000000-0000-4000-8000-000000197312';

function harness() {
  const commands: Array<Command<unknown>> = [];
  const bus = {
    async run<T>(command: Command<T>): Promise<T> {
      commands.push(command as Command<unknown>);
      return undefined as T;
    },
  } as unknown as CommandBus;
  const em = {
    async findOne() {
      return null;
    },
    async find() {
      return [];
    },
    async flush() {
      throw new Error('the service must not flush a write of its own');
    },
  } as unknown as EntityManager;
  const categoryWrites: string[] = [];
  const service = new ThresholdAdminService(
    () => em,
    {
      findById: async (id: string) => (id === CATEGORY ? { id } : null),
      listWithInventoryThresholds: async () => [],
    } as unknown as CatalogCategoryReadPort,
    {
      setInventoryThresholds: async (id: string) => {
        categoryWrites.push(id);
      },
    } as unknown as CatalogCategoryCommandPort,
    {
      findById: async (id: string) => (id === PRODUCT ? { id } : null),
    } as unknown as CatalogProductReadPort,
    bus,
  );
  return { service, commands, categoryWrites };
}

describe('ThresholdAdminService.patch (#1973)', () => {
  it('runs the global and per-product half as exactly one Command', async () => {
    const h = harness();
    await h.service.patch(
      {
        global: { high: 10 },
        perProduct: [{ productId: PRODUCT, low: 1 }],
      },
      NO_PRODUCT_PREDICATE,
    );
    expect(h.commands.map((c) => [c.action, c.objectType, c.objectId])).toEqual([
      ['low_stock_threshold.update', 'low_stock_threshold', 'global'],
    ]);
  });

  it('runs no Command for a category-only patch, which catalog writes and audits', async () => {
    const h = harness();
    await h.service.patch({ perCategory: [{ categoryId: CATEGORY, low: 2 }] }, NO_PRODUCT_PREDICATE);
    expect(h.commands).toEqual([]);
    expect(h.categoryWrites).toEqual([CATEGORY]);
  });

  it('refuses an unknown product before any write', async () => {
    const h = harness();
    await expect(
      h.service.patch({ global: { high: 1 }, perProduct: [{ productId: 'missing', low: 1 }] }, NO_PRODUCT_PREDICATE),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(h.commands).toEqual([]);
  });
});

/**
 * Spec 202 (FR-083) — the per-product thresholds a restricted administrator reads are those of the
 * products they may see; the global and per-category ones are no product's.
 */
describe('ThresholdAdminService.read — per-product thresholds of visible products only (spec 202)', () => {
  const SHOWN = '00000000-0000-4000-8000-000000193401';
  const HIDDEN = '00000000-0000-4000-8000-000000193402';

  function reader() {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const em = {
      async findOne() {
        return null;
      },
      async find() {
        return [SHOWN, HIDDEN].map((scopeId) => ({ scopeKind: 'product', scopeId, thresholdHigh: 9, thresholdMedium: 5, thresholdLow: 1 }));
      },
      async execute(sql: string, params: unknown[]) {
        statements.push({ sql, params });
        return [{ id: SHOWN }];
      },
    } as unknown as EntityManager;
    const service = new ThresholdAdminService(
      () => em,
      { listWithInventoryThresholds: async () => [] } as unknown as CatalogCategoryReadPort,
      {} as CatalogCategoryCommandPort,
      {} as CatalogProductReadPort,
      {} as CommandBus,
    );
    return { service, statements };
  }

  it('a caller that narrows nothing reads every product, asking nothing more', async () => {
    const { service, statements } = reader();
    const view = await service.read(NO_PRODUCT_PREDICATE);
    expect(view.perProduct.map((p) => p.productId)).toEqual([SHOWN, HIDDEN]);
    expect(statements).toEqual([]);
  });

  it('a narrowed caller reads the products its predicate lets through', async () => {
    const { service, statements } = reader();
    const view = await service.read({ kind: 'sql', fragment: { sql: '"t"."scope_id" = ?', params: [SHOWN] } } as never);
    expect(view.perProduct.map((p) => p.productId)).toEqual([SHOWN]);
    expect(statements).toHaveLength(1);
    expect(statements[0]!.sql).toContain('("t"."scope_id" = ?)');
    expect(statements[0]!.params).toEqual([SHOWN]);
  });

  it('a caller who may see no product reads none', async () => {
    const { service } = reader();
    const view = await service.read({ kind: 'deny' } as never);
    expect(view.perProduct).toEqual([]);
    expect(view.global).toEqual({ high: 100, medium: 20, low: 1 });
  });
});
