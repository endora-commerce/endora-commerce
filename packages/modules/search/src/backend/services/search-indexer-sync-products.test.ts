import type { EntityManager } from '@mikro-orm/postgresql';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CatalogAttributeReadPort,
  CatalogCategoryReadPort,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CatalogProductRecord,
  ChannelAvailability,
} from '@endora-commerce/contracts';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';

/**
 * `syncProducts` — the batched index write behind the queued index updates (spec 202, research
 * R-22 item 5).
 *
 * One call reconciles every channel index against a batch of products, read in batches: one
 * product read, one category read, one override read, and per channel one membership read and one
 * availability read. Per channel it enqueues **one** `addDocuments` (the publishable members) and
 * **one** `deleteDocuments` (every other id of the batch — non-member, unpublishable, archived, or
 * no longer existing), then awaits the batch's tasks together. `upsertProduct` is `syncProducts`
 * of one id, and writes the document it always wrote.
 *
 * The Meilisearch client is replaced; nothing else of the indexer is.
 */

interface Call {
  indexUid: string;
  op: 'add' | 'delete' | 'wipe' | 'settings';
  payload: unknown;
  taskUid: number;
}

const calls: Call[] = [];
const waited: number[] = [];
let nextTaskUid = 0;
/** What `waitForTask` answers per task uid; absent ⇒ succeeded. */
const settledAs = new Map<number, { status: string; error?: unknown; indexUid?: string }>();
/** Set to make the next `addDocuments` on this index answer a refused task. */
const refuseAddOn = new Set<string>();

vi.mock('meilisearch', () => {
  class FakeIndex {
    constructor(private readonly uid: string) {}
    async addDocuments(documents: unknown[]) {
      nextTaskUid += 1;
      calls.push({ indexUid: this.uid, op: 'add', payload: documents, taskUid: nextTaskUid });
      if (refuseAddOn.has(this.uid)) {
        settledAs.set(nextTaskUid, {
          status: 'failed',
          indexUid: this.uid,
          error: {
            message: 'Document identifier `"bad id"` is invalid.',
            code: 'invalid_document_id',
            type: 'invalid_request',
            link: 'https://docs.meilisearch.com/errors#invalid_document_id',
          },
        });
      }
      return { taskUid: nextTaskUid, indexUid: this.uid };
    }
    async deleteDocuments(ids: string[]) {
      nextTaskUid += 1;
      calls.push({ indexUid: this.uid, op: 'delete', payload: ids, taskUid: nextTaskUid });
      return { taskUid: nextTaskUid, indexUid: this.uid };
    }
    async deleteAllDocuments() {
      nextTaskUid += 1;
      calls.push({ indexUid: this.uid, op: 'wipe', payload: null, taskUid: nextTaskUid });
      return { taskUid: nextTaskUid, indexUid: this.uid };
    }
    async updateSearchableAttributes(value: unknown) {
      nextTaskUid += 1;
      calls.push({ indexUid: this.uid, op: 'settings', payload: value, taskUid: nextTaskUid });
      return { taskUid: nextTaskUid, indexUid: this.uid };
    }
    async updateFilterableAttributes(value: unknown) {
      return this.updateSearchableAttributes(value);
    }
    async updateSortableAttributes(value: unknown) {
      return this.updateSearchableAttributes(value);
    }
    async deleteDocument(id: string) {
      throw new Error(`per-document delete of ${id} — syncProducts deletes in one batch per channel`);
    }
  }
  class Meilisearch {
    tasks = {
      waitForTask: async (uid: number) => {
        waited.push(uid);
        const settled = settledAs.get(uid);
        return settled ? { uid, ...settled } : { uid, status: 'succeeded', error: null };
      },
    };
    async getIndex(uid: string) {
      return new FakeIndex(uid);
    }
  }
  return { Meilisearch };
});

const { SearchIndexer, SearchIndexTaskFailed, SearchIndexLeaseLost } = await import('./search-indexer.js');

const CH_A = { id: 'ch-a', code: 'a', defaultLanguage: 'pl-PL', languages: ['pl-PL'] };
const CH_B = { id: 'ch-b', code: 'b', defaultLanguage: 'pl-PL', languages: ['pl-PL'] };

function productRecord(id: string, attributeValues: Record<string, unknown> = {}): CatalogProductRecord {
  return {
    id,
    sku: `SKU-${id}`,
    slug: `slug-${id}`,
    type: 'simple',
    status: 'active',
    name: `Product ${id}`,
    description: '',
    stockMode: null,
    visibility: 'public',
    attributeValues,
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

const live = (languages: string[]): ChannelAvailability =>
  ({
    liveLanguages: languages,
    window: { from: null, until: null },
    audience: { visibility: 'public', allowedOrganizationIds: [] },
  }) as unknown as ChannelAvailability;

interface Fixture {
  products: CatalogProductRecord[];
  /** channel id → member product ids */
  members: Record<string, string[]>;
  /** channel id → product id → availability */
  availability: Record<string, Record<string, ChannelAvailability>>;
  categories?: Array<{ productId: string; categoryId: string; slug: string }>;
  channels?: Array<typeof CH_A>;
  /** channel id → the category ids it shows; every category when absent. */
  served?: Record<string, string[]>;
}

function build(fixture: Fixture, options: { recordCategoryScope?: (channelId: string, restricted: boolean) => Promise<void> } = {}) {
  const reads = {
    findByIds: [] as string[][],
    findById: 0,
    listAssignmentsForProducts: [] as string[][],
    listValueOverridesByProductIds: 0,
    filterEntityIdsInChannel: [] as string[],
    describeChannelAvailability: [] as string[],
    listChannelsForEntity: 0,
  };
  const indexer = new SearchIndexer({
    attributeRead: {
      listAll: async () => [],
      listByFlag: async () => [],
    } as unknown as CatalogAttributeReadPort,
    products: {
      findByIds: async (ids: string[]) => {
        reads.findByIds.push([...ids]);
        return fixture.products.filter((p) => ids.includes(p.id));
      },
      findById: async (id: string) => {
        reads.findById += 1;
        return fixture.products.find((p) => p.id === id) ?? null;
      },
      listValueOverridesByProductIds: async () => {
        reads.listValueOverridesByProductIds += 1;
        return [];
      },
    } as unknown as CatalogProductReadPort,
    categories: {
      listAssignmentsForProducts: async (ids: string[]) => {
        reads.listAssignmentsForProducts.push([...ids]);
        return (fixture.categories ?? []).filter((c) => ids.includes(c.productId));
      },
      servedOnChannel: async (ids: readonly string[], channelId: string) =>
        new Set(ids.filter((id) => fixture.served?.[channelId]?.includes(id) ?? true)),
    } as unknown as CatalogCategoryReadPort,
    channelMembership: {
      filterEntityIdsInChannel: async (channelId: string, entityType: string, ids: readonly string[]) => {
        expect(entityType).toBe('product');
        reads.filterEntityIdsInChannel.push(channelId);
        return ids.filter((id) => (fixture.members[channelId] ?? []).includes(id));
      },
      listChannelsForEntity: async () => {
        reads.listChannelsForEntity += 1;
        return [];
      },
      listEntityIdsForChannel: async (channelId: string) => {
        const entityIds = fixture.members[channelId] ?? [];
        return { entityIds, total: entityIds.length };
      },
    } as unknown as SalesChannelMembershipPort,
    availability: {
      describeChannelAvailability: async (ids: string[], channelId: string) => {
        reads.describeChannelAvailability.push(channelId);
        const answer = new Map<string, ChannelAvailability>();
        for (const id of ids) {
          const a = fixture.availability[channelId]?.[id];
          if (a) answer.set(id, a);
        }
        return answer;
      },
    } as unknown as Pick<CatalogProductAvailabilityPort, 'describeChannelAvailability'>,
    ...(options.recordCategoryScope !== undefined ? { categoryScope: { recordCategoryScope: options.recordCategoryScope } } : {}),
  });
  const em = { find: async () => fixture.channels ?? [CH_A, CH_B] } as unknown as EntityManager;
  return { indexer, em, reads };
}

beforeEach(() => {
  calls.length = 0;
  waited.length = 0;
  settledAs.clear();
  refuseAddOn.clear();
});

const byIndex = (indexUid: string, op: Call['op']) => calls.filter((c) => c.indexUid === indexUid && c.op === op);

describe('SearchIndexer.syncProducts', () => {
  // p1: member of A (live) and B (on in no language there); p2: member of A, archived (on in no
  // language anywhere); p3: no longer exists; p4: member of nothing.
  const fixture: Fixture = {
    products: [productRecord('p1'), { ...productRecord('p2'), archivedAt: new Date('2026-02-01T00:00:00.000Z') }, productRecord('p4')],
    members: { 'ch-a': ['p1', 'p2'], 'ch-b': ['p1'] },
    availability: {
      'ch-a': { p1: live(['pl-PL']), p2: live([]) },
      'ch-b': { p1: live([]) },
    },
  };

  it('makes one add (publishable members) and one delete (every other id) per channel', async () => {
    const { indexer, em } = build(fixture);
    await indexer.syncProducts(em, ['p1', 'p2', 'p3', 'p4']);

    expect(byIndex('products_a', 'add')).toHaveLength(1);
    expect((byIndex('products_a', 'add')[0]!.payload as Array<{ id: string }>).map((d) => d.id)).toEqual(['p1']);
    expect(byIndex('products_a', 'delete').map((c) => c.payload)).toEqual([['p2', 'p3', 'p4']]);

    // Nothing publishable on B: no add, every id deleted.
    expect(byIndex('products_b', 'add')).toHaveLength(0);
    expect(byIndex('products_b', 'delete').map((c) => c.payload)).toEqual([['p1', 'p2', 'p3', 'p4']]);
  });

  it('checks the drain lease before each enqueue: lost after the first channel, nothing more is enqueued', async () => {
    const { indexer, em } = build(fixture);
    let lost = false;
    const guard = {
      isLeaseLost: () => {
        // Lost once the first write of the batch is enqueued.
        if (calls.length > 0) lost = true;
        return lost;
      },
    };
    await expect(indexer.syncProducts(em, ['p1', 'p2', 'p3', 'p4'], undefined, guard)).rejects.toBeInstanceOf(SearchIndexLeaseLost);
    expect(calls.map((c) => `${c.indexUid}:${c.op}`)).toEqual(['products_a:add']);
  });

  it('a full reindex checks the lease before each write: lost after the first wipe, nothing more is written', async () => {
    const { indexer, em } = build(fixture);
    let lost = false;
    const guard = {
      isLeaseLost: () => {
        if (calls.some((c) => c.op === 'wipe')) lost = true;
        return lost;
      },
    };
    await expect(indexer.reindexAllChannels(em, guard)).rejects.toBeInstanceOf(SearchIndexLeaseLost);
    // The wipe is in place (no index swap), so nothing may follow it once the lease is gone.
    expect(calls.map((c) => `${c.indexUid}:${c.op}`)).toEqual(['products_a:wipe']);
  });

  it('a full reindex with its lease held writes every channel', async () => {
    const { indexer, em } = build(fixture);
    await indexer.reindexAllChannels(em, { isLeaseLost: () => false });
    expect(calls.filter((c) => c.op === 'wipe').map((c) => c.indexUid)).toEqual(['products_a', 'products_b']);
    expect(calls.some((c) => c.op === 'add')).toBe(true);
  });

  it('the attribute settings rewrite stops at a lost lease', async () => {
    const { indexer, em } = build(fixture);
    let lost = false;
    const guard = {
      isLeaseLost: () => {
        if (calls.length > 0) lost = true;
        return lost;
      },
    };
    await expect(indexer.refreshAttributeSettings(em, guard)).rejects.toBeInstanceOf(SearchIndexLeaseLost);
    // Channel A's settings were enqueued before the loss; channel B's never are.
    expect(new Set(calls.map((c) => c.indexUid))).toEqual(new Set(['products_a']));
  });

  it('a lease never lost changes nothing', async () => {
    const { indexer, em } = build(fixture);
    await indexer.syncProducts(em, ['p1', 'p2', 'p3', 'p4'], undefined, { isLeaseLost: () => false });
    expect(calls).toHaveLength(3);
  });

  it('awaits every task of the batch, after enqueueing them all', async () => {
    const { indexer, em } = build(fixture);
    await indexer.syncProducts(em, ['p1', 'p2', 'p3', 'p4']);
    expect([...waited].sort()).toEqual(calls.map((c) => c.taskUid).sort());
  });

  it('reads in batches: one product, category and override read; one membership and at most one availability read per channel', async () => {
    const { indexer, em, reads } = build(fixture);
    await indexer.syncProducts(em, ['p1', 'p2', 'p3', 'p4']);

    expect(reads.findByIds).toEqual([['p1', 'p2', 'p3', 'p4']]);
    expect(reads.findById).toBe(0);
    expect(reads.listAssignmentsForProducts).toHaveLength(1);
    expect(reads.listValueOverridesByProductIds).toBe(1);
    expect(reads.filterEntityIdsInChannel.sort()).toEqual(['ch-a', 'ch-b']);
    expect(reads.describeChannelAvailability.length).toBeLessThanOrEqual(2);
    expect(new Set(reads.describeChannelAvailability).size).toBe(reads.describeChannelAvailability.length);
    expect(reads.listChannelsForEntity).toBe(0);
  });

  it('deletes a product that no longer exists from every channel index', async () => {
    const { indexer, em } = build({ products: [], members: {}, availability: {} });
    await indexer.syncProducts(em, ['gone']);
    expect(calls.filter((c) => c.op === 'add')).toEqual([]);
    expect(calls.filter((c) => c.op === 'delete').map((c) => [c.indexUid, c.payload])).toEqual([
      ['products_a', ['gone']],
      ['products_b', ['gone']],
    ]);
  });

  it('does nothing for an empty batch', async () => {
    const { indexer, em, reads } = build(fixture);
    await indexer.syncProducts(em, []);
    expect(calls).toEqual([]);
    expect(reads.findByIds).toEqual([]);
  });

  it('throws SearchIndexTaskFailed carrying the whole Meilisearch error and the index uid when a task is refused', async () => {
    const { indexer, em } = build(fixture);
    refuseAddOn.add('products_a');
    const err = await indexer.syncProducts(em, ['p1', 'p2', 'p3', 'p4']).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(SearchIndexTaskFailed);
    const failure = err as InstanceType<typeof SearchIndexTaskFailed>;
    expect(failure.indexUid).toBe('products_a');
    expect(failure.meilisearchError).toEqual({
      message: 'Document identifier `"bad id"` is invalid.',
      code: 'invalid_document_id',
      type: 'invalid_request',
      link: 'https://docs.meilisearch.com/errors#invalid_document_id',
    });
    // Every other task of the batch was still awaited: a second failure is not hidden behind the first.
    expect([...waited].sort()).toEqual(calls.map((c) => c.taskUid).sort());
  });
});

describe('SearchIndexer.upsertProduct ≡ syncProducts([id])', () => {
  // The fixture of `search-indexer-attribute-values.test.ts`, with a category; the expected
  // document is the one `upsertProduct` wrote before it delegated to `syncProducts`.
  const expected = {
    id: 'p1',
    sku: 'SKU-p1',
    type: 'simple',
    status: 'active',
    slug: 'slug-p1',
    primaryAssetUrl: null,
    categoryIds: ['c1'],
    categorySlugs: ['tools'],
    attributes: { series: ['s-146'], material: 'steel' },
    texts: { 'pl-PL': { name: 'Product p1', description: '', attributes: {}, options: [] } },
    createdAt: 1767225600000,
    updatedAt: 1767225600000,
    liveLanguages: ['pl-PL'],
    publishFromMs: 0,
    publishUntilMs: 9007199254740991,
    visibility: 'public',
    allowedOrganizationIds: [],
  };
  const fixture: Fixture = {
    channels: [{ id: 'ch-1', code: 'pl_retail', defaultLanguage: 'pl-PL', languages: ['pl-PL'] }],
    products: [productRecord('p1', { series: ['s-146'], material: 'steel' })],
    members: { 'ch-1': ['p1'] },
    availability: { 'ch-1': { p1: live(['pl-PL']) } },
    categories: [{ productId: 'p1', categoryId: 'c1', slug: 'tools' }],
  };

  it('writes the document upsertProduct always wrote, and answers the channel codes it touched', async () => {
    const { indexer, em } = build(fixture);
    expect(await indexer.upsertProduct(em, 'p1')).toEqual(['pl_retail']);
    expect(byIndex('products_pl_retail', 'add').map((c) => c.payload)).toEqual([[expected]]);
  });

  it('syncProducts([id]) writes the same document', async () => {
    const { indexer, em } = build(fixture);
    await indexer.syncProducts(em, ['p1']);
    expect(byIndex('products_pl_retail', 'add').map((c) => c.payload)).toEqual([[expected]]);
  });

  it('deleteProduct removes an archived product through the same batch delete', async () => {
    const { indexer, em } = build({ ...fixture, availability: { 'ch-1': { p1: live([]) } } });
    expect(await indexer.deleteProduct(em, 'p1')).toEqual(['pl_retail']);
    expect(calls.map((c) => [c.indexUid, c.op, c.payload])).toEqual([['products_pl_retail', 'delete', ['p1']]]);
  });
});

// Issue #2680 — a document's categories are the ones its channel shows: a category the channel
// does not show is no filter there, as an inactive one is not.
describe('SearchIndexer — a product’s categories per channel', () => {
  const fixture: Fixture = {
    products: [productRecord('p1')],
    members: { 'ch-a': ['p1'], 'ch-b': ['p1'] },
    availability: { 'ch-a': { p1: live(['pl-PL']) }, 'ch-b': { p1: live(['pl-PL']) } },
    categories: [
      { productId: 'p1', categoryId: 'c-tools', slug: 'tools' },
      { productId: 'p1', categoryId: 'c-gifts', slug: 'gifts' },
    ],
    served: { 'ch-a': ['c-tools', 'c-gifts'], 'ch-b': ['c-tools'] },
  };
  const slugsIn = (indexUid: string) =>
    (byIndex(indexUid, 'add')[0]!.payload as Array<{ categorySlugs: string[]; categoryIds: string[] }>)[0]!;

  it('the incremental sync', async () => {
    const { indexer, em } = build(fixture);
    await indexer.syncProducts(em, ['p1']);
    expect(slugsIn('products_a')).toMatchObject({ categorySlugs: ['tools', 'gifts'], categoryIds: ['c-tools', 'c-gifts'] });
    expect(slugsIn('products_b')).toMatchObject({ categorySlugs: ['tools'], categoryIds: ['c-tools'] });
  });

  /** Live category assignments per channel, answered by the category port's fake. */
  function withCategoryAssignments(indexer: unknown, assigned: Record<string, string[]>): void {
    (indexer as { categories: { channelRestrictsCategories: unknown } }).categories.channelRestrictsCategories = async (
      channelId: string,
    ) => (assigned[channelId] ?? []).length > 0;
  }

  // Issue #2680 (#2878 review) — the state a channel's documents are projected under: whether it has
  // any category assignment, read as it is now; the subscriber compares it with the recorded one.
  it('a channel has category assignments when it has at least one', async () => {
    const { indexer } = build(fixture);
    withCategoryAssignments(indexer, { 'ch-a': ['c-tools'], 'ch-b': [] });
    expect(await indexer.channelHasCategoryAssignments('ch-a')).toBe(true);
    expect(await indexer.channelHasCategoryAssignments('ch-b')).toBe(false);
  });

  // Owner ruling on PR #2921 — an assignment of a deleted category is no assignment, which only the
  // catalogue can tell: the bridge rows stay. The indexer asks catalog and reads no bridge itself.
  it('asks the catalogue whether a channel restricts its categories, not the membership rows', async () => {
    const { indexer } = build(fixture);
    const asked: string[] = [];
    (indexer as unknown as { categories: { channelRestrictsCategories: unknown } }).categories.channelRestrictsCategories =
      async (channelId: string) => {
        asked.push(channelId);
        return false;
      };
    (indexer as unknown as { channelMembership: { listEntityIdsForChannel: unknown } }).channelMembership.listEntityIdsForChannel =
      async () => ({ entityIds: ['c-gone'], total: 1 });
    expect(await indexer.channelHasCategoryAssignments('ch-a')).toBe(false);
    expect(asked).toEqual(['ch-a']);
  });

  it('lists the channels a category is assigned to through the membership', async () => {
    const { indexer } = build(fixture);
    (indexer as unknown as { channelMembership: { listChannelsForEntity: unknown } }).channelMembership.listChannelsForEntity =
      async (entityType: string, entityId: string) =>
        entityType === 'category' && entityId === 'c-tools' ? [{ id: 'ch-a' }, { id: 'ch-b' }] : [];
    expect(await indexer.categoryChannelIds('c-tools')).toEqual(['ch-a', 'ch-b']);
  });

  it('a full reindex records each channel’s state after rebuilding it', async () => {
    const recorded: Array<[string, boolean]> = [];
    const { indexer, em } = build(fixture, { recordCategoryScope: async (channelId, restricted) => void recorded.push([channelId, restricted]) });
    withCategoryAssignments(indexer, { 'ch-a': ['c-tools'], 'ch-b': [] });
    const rebuilt: string[] = [];
    vi.spyOn(indexer, 'reindexChannel').mockImplementation(async (_em, channel) => {
      rebuilt.push(channel.id);
      expect(recorded.map(([id]) => id)).not.toContain(channel.id);
      return { indexUid: `products_${channel.code}`, documentCount: 1 } as Awaited<ReturnType<typeof indexer.reindexChannel>>;
    });
    await indexer.reindexAllChannels(em);
    expect(rebuilt).toEqual(['ch-a', 'ch-b']);
    expect(recorded).toEqual([
      ['ch-a', true],
      ['ch-b', false],
    ]);
  });

  it('a channel whose rebuild fails has nothing recorded', async () => {
    const recorded: string[] = [];
    const { indexer, em } = build(fixture, { recordCategoryScope: async (channelId) => void recorded.push(channelId) });
    withCategoryAssignments(indexer, { 'ch-a': ['c-tools'] });
    vi.spyOn(indexer, 'reindexChannel').mockRejectedValue(new Error('meilisearch down'));
    await expect(indexer.reindexAllChannels(em)).rejects.toThrow('meilisearch down');
    expect(recorded).toEqual([]);
  });
});

