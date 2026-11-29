import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CatalogCategoryCommandPort,
  CatalogCategoryReadPort,
  CatalogProductReadPort,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { ThresholdAdminService } from './threshold-admin-service.js';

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
    await h.service.patch({
      global: { high: 10 },
      perProduct: [{ productId: PRODUCT, low: 1 }],
    });
    expect(h.commands.map((c) => [c.action, c.objectType, c.objectId])).toEqual([
      ['low_stock_threshold.update', 'low_stock_threshold', 'global'],
    ]);
  });

  it('runs no Command for a category-only patch, which catalog writes and audits', async () => {
    const h = harness();
    await h.service.patch({ perCategory: [{ categoryId: CATEGORY, low: 2 }] });
    expect(h.commands).toEqual([]);
    expect(h.categoryWrites).toEqual([CATEGORY]);
  });

  it('refuses an unknown product before any write', async () => {
    const h = harness();
    await expect(
      h.service.patch({ global: { high: 1 }, perProduct: [{ productId: 'missing', low: 1 }] }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(h.commands).toEqual([]);
  });
});
