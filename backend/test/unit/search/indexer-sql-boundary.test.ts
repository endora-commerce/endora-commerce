import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type {
  CatalogAttributeReadPort,
  CatalogCategoryAssignmentRecord,
  CatalogCategoryReadPort,
  CatalogProductReadPort,
  CatalogProductRecord,
} from '@endora-commerce/contracts';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { SalesChannel } from '@endora-commerce/platform/kernel';
import { SearchIndexer } from '../../../../packages/modules/search/src/backend/services/search-indexer.js';

/**
 * A Meilisearch that answers every write with a succeeded task. The membership read is per
 * channel (spec 202, R-22 item 5: `syncProducts` reads one channel's members of the whole batch at
 * once), so the case that proves it needs a channel, and a channel means an index to write to —
 * this keeps that write off the network. What it was asked is not what these cases are about.
 */
vi.mock('meilisearch', () => {
  class FakeIndex {
    async addDocuments() {
      return { taskUid: 1 };
    }
    async deleteDocuments() {
      return { taskUid: 2 };
    }
  }
  class Meilisearch {
    tasks = { waitForTask: async (uid: number) => ({ uid, status: 'succeeded', error: null }) };
    async getIndex() {
      return new FakeIndex();
    }
  }
  return { Meilisearch };
});

/**
 * Feature 075 / D-87 — the indexer's four raw-SQL reaches across the boundary.
 *
 * Phase C converted this file's entity reads to `catalogProductReadPort` and
 * left the statements, because raw SQL names no import specifier and nothing in
 * the tree could see them. The `sql` predicate can, and it found nine: three
 * statements joining `catalog`'s `product_categories` and `categories`, and two
 * touching the `sales_channel_products` bridge Principle XII reserves for the
 * membership accessor.
 *
 * The fake below is what makes these cases able to fail: an `EntityManager`
 * that serves the kernel's own `SalesChannel` rows, refuses every other entity
 * by name, and **throws on any raw statement**, quoting it. Before the cut each
 * case died inside `getConnection().execute`, naming the query that crossed.
 * The previous fake answered `[]` there, which is the fixture-substitution
 * shape `check:fixture-substitution` refuses — a boundary crossing rendered as
 * "no rows".
 */

function productRecord(id: string): CatalogProductRecord {
  return {
    id,
    sku: `SKU-${id}`,
    slug: `slug-${id}`,
    type: 'simple',
    status: 'active',
    name: `Product ${id}`,
    description: null,
    stockMode: null,
    visibility: 'public',
    attributeValues: {},
    allowedOrganizationIds: [],
    attributeSetId: 'set-1',
    downloadAssetId: null,
    downloadUrl: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    archivedAt: null,
    deletedAt: null,
    manageStock: false,
    backorderEnabled: false,
    lowStockThreshold: null,
    lowStockThresholdMode: 'cumulative',
    fulfilmentStrategy: null,
    fulfilmentStrategyWarehouseOrder: null,
    minOrderQuantity: null,
    returnable: false,
  };
}

/**
 * Serves the kernel entity this module is allowed to read and nothing else.
 *
 * The channel list is empty unless a case passes one: `upsertProduct` reads the
 * category assignments *before* it walks the channels, so zero channels is
 * enough for that read. The membership read happens per channel, so its case
 * passes one (and the Meilisearch client above answers its writes).
 */
function boundaryRefusingEm(channels: SalesChannel[] = []): EntityManager {
  const refuseEntity = (entity: { name?: string }): never => {
    throw new Error(
      `search queried '${entity?.name ?? '(anonymous)'}' directly — that row belongs to another module`,
    );
  };
  const refuseSql = (sql: string): never => {
    throw new Error(
      `search ran raw SQL across a module boundary: ${sql.trim().split('\n')[0]?.trim()}`,
    );
  };
  return {
    find: async (entity: { name?: string }) =>
      entity?.name === 'SalesChannel' ? channels : refuseEntity(entity),
    findOne: async (entity: { name?: string }) => refuseEntity(entity),
    execute: async (sql: string) => refuseSql(sql),
    getConnection: () => ({ execute: async (sql: string) => refuseSql(sql) }),
  } as unknown as EntityManager;
}

const attributeRead = {
  listAll: async () => [],
  listByFlag: async () => [],
  getByIdOrKey: async () => null,
  optionLabelIndex: async () => new Map(),
} as unknown as CatalogAttributeReadPort;

interface Recorder {
  assignmentsFor: string[][];
  subtreesFor: string[];
  /** Per-entity reads — the shape the batched indexer must not fall back to. */
  membershipsFor: string[];
  /** The batched sanctioned read: one per channel, every id of the batch. */
  channelMembershipsFor: Array<{ channelId: string; entityType: string; ids: string[] }>;
}

function ports(recorder: Recorder, product: CatalogProductRecord | null): {
  products: CatalogProductReadPort;
  categories: CatalogCategoryReadPort;
  channelMembership: SalesChannelMembershipPort;
  availability: { describeChannelAvailability: () => Promise<Map<string, never>> };
} {
  const assignment = (productId: string): CatalogCategoryAssignmentRecord => ({
    productId,
    categoryId: 'cat-1',
    slug: 'tools',
  });
  return {
    products: {
      findById: async () => product,
      findByIds: async (ids: readonly string[]) => (product ? [...ids].map(productRecord) : []),
      listValueOverridesByProductIds: async () => [],
    } as unknown as CatalogProductReadPort,
    categories: {
      listAssignmentsForProducts: async (productIds: readonly string[]) => {
        recorder.assignmentsFor.push([...productIds]);
        return productIds.map(assignment);
      },
      listProductIdsInSubtree: async (categoryId: string) => {
        recorder.subtreesFor.push(categoryId);
        return ['p1', 'p2'];
      },
      listProductIdsInSubtrees: async (categoryIds: readonly string[]) => {
        recorder.subtreesFor.push(...categoryIds);
        return categoryIds.length === 0 ? [] : ['p1', 'p2'];
      },
      // Issue #2680 — every assigned category is shown on the channel.
      servedOnChannel: async (categoryIds: readonly string[]) => new Set(categoryIds),
      channelRestrictsCategories: async () => false,
    } as unknown as CatalogCategoryReadPort,
    channelMembership: {
      listChannelsForEntity: async (_type: string, entityId: string) => {
        recorder.membershipsFor.push(entityId);
        return [];
      },
      listEntityIdsForChannel: async () => ({ entityIds: [], total: 0 }),
      filterEntityIdsInChannel: async (channelId: string, entityType: string, ids: readonly string[]) => {
        recorder.channelMembershipsFor.push({ channelId, entityType, ids: [...ids] });
        return [];
      },
    } as unknown as SalesChannelMembershipPort,
    // Feature 163 — no channel is linked here, so it is never asked.
    availability: { describeChannelAvailability: async () => new Map<string, never>() },
  };
}

function recorder(): Recorder {
  return { assignmentsFor: [], subtreesFor: [], membershipsFor: [], channelMembershipsFor: [] };
}

describe('search indexer — the raw-SQL reaches cross no module boundary', () => {
  it('reads the channel memberships of a product through the sanctioned bridge accessor', async () => {
    const seen = recorder();
    const indexer = new SearchIndexer({ attributeRead, ...ports(seen, productRecord('p1')) });
    const channel = { id: 'ch-1', code: 'web', defaultLanguage: 'pl-PL', languages: ['pl-PL'] } as unknown as SalesChannel;

    const touched = await indexer.upsertProduct(boundaryRefusingEm([channel]), 'p1');

    expect(touched).toEqual(['web']);
    // Spec 202 (R-22 item 5): one batched read per channel through the membership port — the
    // accessor Principle XII sanctions for `sales_channel_products` — and no raw statement (the
    // EntityManager above throws on one).
    expect(seen.channelMembershipsFor).toEqual([{ channelId: 'ch-1', entityType: 'product', ids: ['p1'] }]);
    expect(seen.membershipsFor).toEqual([]);
  });

  it('reads the category assignments of a product through catalogCategoryReadPort', async () => {
    const seen = recorder();
    const indexer = new SearchIndexer({ attributeRead, ...ports(seen, productRecord('p1')) });

    await indexer.upsertProduct(boundaryRefusingEm(), 'p1');

    expect(seen.assignmentsFor).toEqual([['p1']]);
  });

  it('walks a category subtree through catalogCategoryReadPort', async () => {
    const seen = recorder();
    // No product resolves, so each `upsertProduct` returns before it reaches
    // Meilisearch — the assertion here is the subtree read, not the re-index.
    const indexer = new SearchIndexer({ attributeRead, ...ports(seen, null) });

    const count = await indexer.reindexCategorySubtree(boundaryRefusingEm(), 'cat-1');

    expect(count).toBe(2);
    expect(seen.subtreesFor).toEqual(['cat-1']);
  });
});
