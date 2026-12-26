import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { SEARCH_ATTRIBUTE_SETTINGS_WAIT_MS, SearchEventSubscriber, isSeoOnlyProductChange } from './search-event-subscriber.js';
import { SearchIndexBusy } from './search-index-sync.js';
import { SearchIndexTaskFailed, type SearchIndexer } from './search-indexer.js';

/**
 * The per-product handlers **mark** (spec 202, research R-22 item 1; owner decision Q-S2: every
 * per-product index update is queued, one writer to the index).
 *
 * A product create, edit, archive and delete, a product membership change (issue #240: the
 * binding of a created product to its default channel is what first gives it a channel), a
 * category's subtree and an organisation merge's products each mark the ids; the drain — or, with
 * no queue connection, the inline mode — writes them. The membership handler passes its channel,
 * which the store records after the id. The end-to-end property — created through the admin API,
 * present in Meilisearch without an edit — is
 * `backend/test/integration/search/created-product-indexed.test.ts` (inline mode), and the queued
 * path is `backend/test/integration/search/index-sync-queue.test.ts`.
 */

function harness(mark: (...args: unknown[]) => Promise<void> = async () => undefined) {
  const markFn = vi.fn(mark);
  const onError = vi.fn();
  const categorySubtreeProductIds = vi.fn(async (): Promise<string[]> => ['p-1', 'p-2', 'p-3']);
  const categoriesSubtreeProductIds = vi.fn(async (): Promise<string[]> => ['p-1', 'p-2']);
  const syncProducts = vi.fn(async () => ({ channels: [], written: 0, deleted: 0 }));
  const categoryChannelIds = vi.fn(async (): Promise<string[]> => []);
  const subscriber = new SearchEventSubscriber({
    emFactory: () => ({}) as EntityManager,
    indexer: { categorySubtreeProductIds, categoriesSubtreeProductIds, syncProducts, categoryChannelIds } as unknown as SearchIndexer,
    indexSync: { mark: markFn },
    onError,
  });
  return { subscriber, mark: markFn, onError, categorySubtreeProductIds, categoriesSubtreeProductIds, syncProducts };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SearchEventSubscriber — every per-product handler marks', () => {
  it.each([
    ['product.created.v1', 'onProductUpserted'],
    ['product.updated.v1', 'onProductUpserted'],
    ['product.archived.v1', 'onProductRemoved'],
    ['product.deleted.v1', 'onProductRemoved'],
  ] as const)('%s marks the product', async (eventName, handler) => {
    const h = harness();
    await h.subscriber[handler]('product-1', eventName);
    expect(h.mark.mock.calls).toEqual([[['product-1']]]);
    expect(h.syncProducts).not.toHaveBeenCalled();
  });

  it.each(['add', 'remove'] as const)('a product membership change (%s) marks the product with its channel', async (op) => {
    const h = harness();
    await h.subscriber.onSalesChannelMembershipChanged({
      channelId: 'chan-1',
      entityType: 'product',
      entityId: 'product-1',
      op,
    });
    // One mark reconciles every channel index against the product's memberships, so an `add`
    // and a `remove` take the same call; the channel is recorded for the post-sync announcement.
    expect(h.mark.mock.calls).toEqual([[['product-1'], { channelId: 'chan-1' }]]);
  });

  it('ignores memberships of anything that is not a product', async () => {
    const h = harness();
    await h.subscriber.onSalesChannelMembershipChanged({
      channelId: 'chan-1',
      entityType: 'cms_page',
      entityId: 'page-1',
      op: 'add',
    });
    expect(h.mark).not.toHaveBeenCalled();
  });

  it('category.updated.v1 marks every product of the subtree', async () => {
    const h = harness();
    await h.subscriber.onCategoriesUpdated(['cat-1']);
    expect(h.categorySubtreeProductIds).toHaveBeenCalledWith('cat-1');
    expect(h.mark.mock.calls).toEqual([[['p-1', 'p-2', 'p-3']]]);
  });

  it('the category updates of a commit are read and marked once (issue #3312)', async () => {
    const h = harness();
    for (const id of ['cat-1', 'cat-2', 'cat-1']) h.subscriber.collectCategoryUpdate({ categoryId: id });
    await h.subscriber.handleCollectedCategoryChanges();
    await h.subscriber.handleCollectedCategoryChanges();
    expect(h.categoriesSubtreeProductIds.mock.calls).toEqual([[['cat-1', 'cat-2']]]);
    expect(h.mark).toHaveBeenCalledTimes(1);
  });

  it('a category update that names no category is skipped, and the others are still marked', async () => {
    const h = harness();
    expect([{}, null, { categoryId: '' }, { categoryId: 'cat-1' }].map((payload) => h.subscriber.collectCategoryUpdate(payload))).toEqual([false, false, false, true]);
    await h.subscriber.handleCollectedCategoryChanges();
    expect(h.mark).toHaveBeenCalledTimes(1);
  });

  it('category.deleted.v1 marks every product of the subtree (issue #1971)', async () => {
    const h = harness();
    await h.subscriber.onCategoryDeleted('cat-1');
    expect(h.categorySubtreeProductIds).toHaveBeenCalledWith('cat-1');
    expect(h.mark.mock.calls).toEqual([[['p-1', 'p-2', 'p-3']]]);
    expect(h.syncProducts).not.toHaveBeenCalled();
  });

  it('markProducts (an organisation merge, through searchReindexPort) marks the products', async () => {
    const h = harness();
    await h.subscriber.markProducts(['a', 'b'], 'organization.merge');
    expect(h.mark.mock.calls).toEqual([[['a', 'b']]]);
  });

  it('marks nothing for an empty subtree or list', async () => {
    const h = harness();
    h.categorySubtreeProductIds.mockResolvedValueOnce([]);
    await h.subscriber.onCategoriesUpdated(['cat-empty']);
    await h.subscriber.markProducts([], 'organization.merge');
    expect(h.mark).not.toHaveBeenCalled();
  });

  it('swallows a mark failure like every other handler, and reports it with the event name', async () => {
    const h = harness(async () => {
      throw new Error('Connection is closed.');
    });
    await expect(
      h.subscriber.onSalesChannelMembershipChanged({ channelId: 'chan-1', entityType: 'product', entityId: 'product-1', op: 'add' }),
    ).resolves.toBeUndefined();
    expect(h.onError).toHaveBeenCalledTimes(1);
    expect(h.onError.mock.calls[0]![1]).toBe('sales_channels.membership_changed');
    expect(h.onError.mock.calls[0]![2]).toEqual({ searchIndexMarkFailed: true, productIds: ['product-1'], channelId: 'chan-1' });
  });

  it.each([
    ['product.updated.v1', (h: ReturnType<typeof harness>) => h.subscriber.onProductUpserted('product-1', 'product.updated.v1'), ['product-1']],
    ['product.deleted.v1', (h: ReturnType<typeof harness>) => h.subscriber.onProductRemoved('product-1', 'product.deleted.v1'), ['product-1']],
    ['category.updated.v1', (h: ReturnType<typeof harness>) => h.subscriber.onCategoriesUpdated(['cat-1']), ['p-1', 'p-2', 'p-3']],
    ['organization.merge', (h: ReturnType<typeof harness>) => h.subscriber.markProducts(['p-9'], 'organization.merge'), ['p-9']],
  ] as const)('a failed mark of %s is reported as one, with the ids it lost', async (eventName, run, productIds) => {
    const h = harness(async () => {
      throw new Error('Connection is closed.');
    });
    await run(h);
    expect(h.onError.mock.calls).toHaveLength(1);
    expect(h.onError.mock.calls[0]![1]).toBe(eventName);
    expect(h.onError.mock.calls[0]![2]).toEqual({ searchIndexMarkFailed: true, productIds });
  });

  it('a failed subtree read is not reported as a failed mark', async () => {
    const h = harness();
    h.categorySubtreeProductIds.mockRejectedValueOnce(new Error('catalog read failed'));
    await h.subscriber.onCategoriesUpdated(['cat-1']);
    expect(h.onError.mock.calls).toHaveLength(1);
    expect(h.onError.mock.calls[0]![2]).toBeUndefined();
  });

  it('without an index sync of its own, writes at once through syncProducts (a test wiring its own subscriber)', async () => {
    const syncProducts = vi.fn(async (_em: unknown, _ids: readonly string[]) => ({ channels: [], written: 1, deleted: 0 }));
    const subscriber = new SearchEventSubscriber({
      emFactory: () => ({}) as EntityManager,
      indexer: { syncProducts } as unknown as SearchIndexer,
      onError: vi.fn(),
    });
    const productId = '0b6f3c1e-2d4a-4e5f-8a9b-1c2d3e4f5a6b';
    await subscriber.onProductUpserted(productId, 'product.updated.v1');
    expect(syncProducts.mock.calls.map((c) => c[1])).toEqual([[productId]]);
  });
});

describe('SearchEventSubscriber — attribute.updated.v1 (spec 202, review checkpoint 4, W3)', () => {
  it('rewrites the index settings under the index-sync lease, waiting up to 2 minutes', async () => {
    const refreshAttributeSettings = vi.fn(async () => ['a']);
    const leases: Array<{ reason: string; waitMs: number | undefined }> = [];
    const subscriber = new SearchEventSubscriber({
      emFactory: () => ({}) as EntityManager,
      indexer: { refreshAttributeSettings } as unknown as SearchIndexer,
      indexSync: {
        mark: vi.fn(),
        exclusive: async (reason, work, options) => {
          leases.push({ reason, waitMs: options?.waitMs });
          return work({ isLeaseLost: () => false });
        },
      },
      onError: vi.fn(),
    });
    await subscriber.onAttributeUpdated();
    expect(refreshAttributeSettings).toHaveBeenCalledTimes(1);
    expect(leases).toEqual([{ reason: 'search: attribute settings refresh', waitMs: SEARCH_ATTRIBUTE_SETTINGS_WAIT_MS }]);
  });

  it('a lease still busy after the wait: the rewrite is deferred to the drain, durably, and said so at warn', async () => {
    const refreshAttributeSettings = vi.fn();
    const onError = vi.fn();
    const markSettingsDirty = vi.fn(async () => undefined);
    const subscriber = new SearchEventSubscriber({
      emFactory: () => ({}) as EntityManager,
      indexer: { refreshAttributeSettings } as unknown as SearchIndexer,
      indexSync: {
        mark: vi.fn(),
        exclusive: async () => {
          throw new SearchIndexBusy('search: attribute settings refresh', SEARCH_ATTRIBUTE_SETTINGS_WAIT_MS);
        },
        markSettingsDirty,
      },
      onError,
    });
    await subscriber.onAttributeUpdated();
    expect(refreshAttributeSettings).not.toHaveBeenCalled();
    expect(markSettingsDirty).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![1]).toBe('attribute.updated.v1');
    expect(onError.mock.calls[0]![2]).toEqual({ searchIndexSettingsDeferred: true });
  });

  it('the default logger says a deferred rewrite at warn, with its field', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const subscriber = new SearchEventSubscriber({
      emFactory: () => ({}) as EntityManager,
      indexer: { refreshAttributeSettings: vi.fn() } as unknown as SearchIndexer,
      indexSync: {
        mark: vi.fn(),
        exclusive: async () => {
          throw new SearchIndexBusy('search: attribute settings refresh', SEARCH_ATTRIBUTE_SETTINGS_WAIT_MS);
        },
        markSettingsDirty: async () => undefined,
      },
    });
    await subscriber.onAttributeUpdated();
    const line = JSON.parse(warn.mock.calls[0]![0] as string) as Record<string, unknown>;
    expect(line).toMatchObject({ level: 'warn', module: 'search', eventName: 'attribute.updated.v1', searchIndexSettingsDeferred: true });
  });
});

describe('SearchEventSubscriber — the default logger keeps the whole error', () => {
  it('a failed mark (Redis down) is logged at error with the alertable searchIndexMarkFailed, the event, the ids and the whole error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const redisDown = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6379'), { code: 'ECONNREFUSED', errno: -111, syscall: 'connect', address: '127.0.0.1', port: 6379 });
    const subscriber = new SearchEventSubscriber({
      emFactory: () => ({}) as EntityManager,
      indexer: {} as SearchIndexer,
      indexSync: {
        mark: async () => {
          throw redisDown;
        },
      },
    });

    await subscriber.onSalesChannelMembershipChanged({ channelId: 'chan-1', entityType: 'product', entityId: 'product-1', op: 'remove' });

    expect(warn).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    const line = JSON.parse(error.mock.calls[0]![0] as string) as Record<string, unknown>;
    expect(line).toMatchObject({
      level: 'error',
      module: 'search',
      searchIndexMarkFailed: true,
      eventName: 'sales_channels.membership_changed',
      productIds: ['product-1'],
      channelId: 'chan-1',
      error: { name: 'Error', message: 'connect ECONNREFUSED 127.0.0.1:6379', code: 'ECONNREFUSED', syscall: 'connect', port: 6379 },
    });
    expect((line['error'] as { stack: string }).stack).toContain('ECONNREFUSED');
  });

  it('logs name, message, stack, the Meilisearch error and the cause — not err.message alone', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new SearchIndexTaskFailed({
      taskUid: 7,
      what: '1-document upsert into products_default',
      status: 'failed',
      meilisearchCode: 'invalid_document_fields',
      detail: 'bad field',
      meilisearchError: {
        message: 'bad field',
        code: 'invalid_document_fields',
        type: 'invalid_request',
        link: 'https://docs.meilisearch.com/errors#invalid_document_fields',
      },
      indexUid: 'products_default',
    });
    Object.defineProperty(failure, 'cause', { value: { message: 'response body', code: 'x' }, enumerable: false });
    const subscriber = new SearchEventSubscriber({
      emFactory: () => ({}) as EntityManager,
      indexer: {} as SearchIndexer,
      indexSync: {
        mark: async () => {
          throw failure;
        },
      },
    });

    await subscriber.onProductUpserted('product-1', 'product.updated.v1');

    expect(warn).toHaveBeenCalledTimes(1);
    const line = JSON.parse(warn.mock.calls[0]![0] as string) as Record<string, unknown>;
    expect(line).toMatchObject({ level: 'error', module: 'search', eventName: 'product.updated.v1', searchIndexMarkFailed: true });
    expect(line['error']).toMatchObject({
      name: 'SearchIndexTaskFailed',
      message: failure.message,
      indexUid: 'products_default',
      taskUid: 7,
      meilisearchError: failure.meilisearchError,
      cause: { message: 'response body', code: 'x' },
    });
    expect((line['error'] as { stack: string }).stack).toContain('SearchIndexTaskFailed');
  });
});

/**
 * Issue #2428 — a `category.deleted.v1` payload that fails the contract's
 * schema was dropped with nothing logged, so a drift in its shape would stop
 * the re-index of the deleted category's products without a trace. It is now
 * logged like any other failure of a search subscriber: once, under the event
 * name, with the parse issues.
 */
describe('SearchEventSubscriber.onCategoryDeletedEvent', () => {
  // Spec 202 (R-22) — a deleted category's products are marked for the queued sync, not
  // re-indexed in the handler; `harness()` above is the marking subscriber.
  it('marks the deleted category\'s products for a well-formed payload', async () => {
    const h = harness();
    const categoryId = '00000000-0000-4000-8000-000000000001';
    await h.subscriber.onCategoryDeletedEvent({
      eventId: '00000000-0000-4000-8000-0000000000e1',
      occurredAt: new Date().toISOString(),
      categoryId,
    });
    expect(h.categorySubtreeProductIds).toHaveBeenCalledWith(categoryId);
    expect(h.mark.mock.calls).toEqual([[['p-1', 'p-2', 'p-3']]]);
    expect(h.onError).not.toHaveBeenCalled();
  });

  it('logs a malformed payload under the event name, with the parse issues, and marks nothing', async () => {
    const h = harness();
    await h.subscriber.onCategoryDeletedEvent({ id: 'not-the-field-the-contract-names' });
    expect(h.categorySubtreeProductIds).not.toHaveBeenCalled();
    expect(h.mark).not.toHaveBeenCalled();
    expect(h.onError).toHaveBeenCalledTimes(1);
    const [err, eventName] = h.onError.mock.calls[0]!;
    expect(eventName).toBe('category.deleted.v1');
    expect(String((err as Error).message)).toMatch(/malformed payload/);
    expect(String((err as Error).message)).toMatch(/categoryId/);
  });
});

/**
 * Spec 216 (FR-047; OQ-7 ruled B on 2026-12-23) — `search` indexes no SEO field, so a
 * `product.updated.v1` whose changed fields are only SEO ones queues no re-index: `seo`, which every
 * product SEO write names, and `seo:<field>`, which names each SEO field it changed. A 30 000-row
 * products import of titles then marks nothing. Any other field, no `changedFields` at all, or an
 * empty list re-indexes as before.
 */
describe('SearchEventSubscriber.onProductUpdated — SEO-only changes are skipped (spec 216)', () => {
  it.each([[['seo']], [['seo', 'seo:title']], [['seo', 'seo:title', 'seo:ogImageUrl']], [['seo:robots']]])(
    'changedFields %j queues no re-index',
    async (changedFields) => {
      const h = harness();
      await h.subscriber.onProductUpdated({ productId: 'product-1', changedFields });
      expect(h.mark).not.toHaveBeenCalled();
      expect(isSeoOnlyProductChange(changedFields)).toBe(true);
    },
  );

  it.each([[['seo', 'name']], [['seo', 'seo:title', 'urlKeys']], [['name']], [[]], [undefined], [['seoTitle']], [['seo_title']]])(
    'changedFields %j re-indexes as today',
    async (changedFields) => {
      const h = harness();
      await h.subscriber.onProductUpdated({ productId: 'product-1', ...(changedFields !== undefined ? { changedFields } : {}) });
      expect(h.mark.mock.calls).toEqual([[['product-1']]]);
      expect(isSeoOnlyProductChange(changedFields)).toBe(false);
    },
  );
});

/**
 * Issue #2680 (#2878 review) — a document's categories are the ones its channel shows, and whether
 * a channel shows every category or only its assigned ones turns on whether it has any category
 * assignment. That is decided from the state the channel's documents were last projected under,
 * kept beside the marks, and never from a count read after the commit: several categories joining
 * or leaving at once all read the final count.
 */
describe('SearchEventSubscriber — a category joining or leaving a channel', () => {
  function categoryHarness(options: {
    restrictedNow: boolean;
    known?: boolean;
    mark?: (...args: unknown[]) => Promise<void>;
  }) {
    const scope = new Map<string, boolean>();
    if (options.known !== undefined) scope.set('chan-1', options.known);
    const mark = vi.fn(options.mark ?? (async () => undefined));
    const recordCategoryScope = vi.fn(async (channelId: string, restricted: boolean) => {
      scope.set(channelId, restricted);
    });
    const onError = vi.fn();
    const indexer = {
      channelHasCategoryAssignments: vi.fn(async () => options.restrictedNow),
      channelProductIds: vi.fn(async (): Promise<string[]> => ['all-1', 'all-2', 'all-3', 'all-4']),
      categorySubtreeProductIds: vi.fn(async (): Promise<string[]> => ['p-1', 'p-2']),
      categoryChannelIds: vi.fn(async (): Promise<string[]> => ['chan-1']),
      syncProducts: vi.fn(),
    };
    const subscriber = new SearchEventSubscriber({
      emFactory: () => ({}) as EntityManager,
      indexer: indexer as unknown as SearchIndexer,
      indexSync: {
        mark,
        categoryScope: async (channelId: string) => scope.get(channelId),
        recordCategoryScope,
      },
      onError,
    });
    const change = (categoryId: string, op: 'add' | 'remove') =>
      subscriber.onSalesChannelMembershipChanged({ channelId: 'chan-1', entityType: 'category', entityId: categoryId, op });
    return { subscriber, mark, recordCategoryScope, onError, indexer, scope, change };
  }

  it('three categories added at once to a channel with none re-project the whole channel once, then their subtrees', async () => {
    // addManyToChannel: every event reads the committed state, three assignments.
    const h = categoryHarness({ restrictedNow: true, known: false });
    await h.change('cat-1', 'add');
    await h.change('cat-2', 'add');
    await h.change('cat-3', 'add');
    expect(h.mark.mock.calls).toEqual([
      [['all-1', 'all-2', 'all-3', 'all-4'], { channelId: 'chan-1' }],
      [['p-1', 'p-2'], { channelId: 'chan-1' }],
      [['p-1', 'p-2'], { channelId: 'chan-1' }],
    ]);
    expect(h.scope.get('chan-1')).toBe(true);
  });

  it('the last three removed at once re-project the whole channel once, then their subtrees', async () => {
    const h = categoryHarness({ restrictedNow: false, known: true });
    await h.change('cat-1', 'remove');
    await h.change('cat-2', 'remove');
    await h.change('cat-3', 'remove');
    expect(h.mark.mock.calls.map(([ids]) => ids)).toEqual([
      ['all-1', 'all-2', 'all-3', 'all-4'],
      ['p-1', 'p-2'],
      ['p-1', 'p-2'],
    ]);
    expect(h.scope.get('chan-1')).toBe(false);
  });

  it('a change that leaves the state as it was re-projects the subtree alone, also when repeated', async () => {
    const h = categoryHarness({ restrictedNow: true, known: true });
    await h.change('cat-1', 'add');
    await h.change('cat-1', 'add');
    expect(h.indexer.channelProductIds).not.toHaveBeenCalled();
    expect(h.mark.mock.calls.map(([ids]) => ids)).toEqual([['p-1', 'p-2'], ['p-1', 'p-2']]);
  });

  it('a channel whose state is not known re-projects the whole channel and records it', async () => {
    const h = categoryHarness({ restrictedNow: false });
    await h.change('cat-1', 'remove');
    expect(h.mark.mock.calls.map(([ids]) => ids)).toEqual([['all-1', 'all-2', 'all-3', 'all-4']]);
    expect(h.recordCategoryScope).toHaveBeenCalledWith('chan-1', false);
  });

  it('a failed mark records nothing, so the next change does the whole channel again', async () => {
    let fail = true;
    const h = categoryHarness({
      restrictedNow: true,
      known: false,
      mark: async () => {
        if (fail) throw new Error('redis down');
      },
    });
    await h.change('cat-1', 'add');
    expect(h.recordCategoryScope).not.toHaveBeenCalled();
    expect(h.onError).toHaveBeenCalledWith(
      expect.any(Error),
      'sales_channels.membership_changed',
      expect.objectContaining({ searchIndexMarkFailed: true, channelId: 'chan-1' }),
    );

    fail = false;
    await h.change('cat-2', 'add');
    expect(h.mark.mock.calls.map(([ids]) => ids)).toEqual([
      ['all-1', 'all-2', 'all-3', 'all-4'],
      ['all-1', 'all-2', 'all-3', 'all-4'],
    ]);
    expect(h.scope.get('chan-1')).toBe(true);
  });

  it('a sync with no state of its own re-projects the whole channel on every category change', async () => {
    const mark = vi.fn(async () => undefined);
    const indexer = {
      channelHasCategoryAssignments: vi.fn(async () => true),
      channelProductIds: vi.fn(async (): Promise<string[]> => ['all-1']),
      categorySubtreeProductIds: vi.fn(async (): Promise<string[]> => ['p-1']),
    };
    const subscriber = new SearchEventSubscriber({
      emFactory: () => ({}) as EntityManager,
      indexer: indexer as unknown as SearchIndexer,
      indexSync: { mark },
    });
    await subscriber.onSalesChannelMembershipChanged({ channelId: 'chan-1', entityType: 'category', entityId: 'cat-1', op: 'add' });
    expect(mark.mock.calls).toEqual([[['all-1'], { channelId: 'chan-1' }]]);
  });
  /**
   * Ruling on PR #2921 — deleting a category leaves its channel rows, but an assignment of a
   * deleted category is no assignment, so deleting a channel's last assigned category flips that
   * channel to showing every category. `category.deleted.v1` therefore runs the same per-channel
   * comparison for each channel the category was assigned to.
   */
  describe('category.deleted.v1 on the channels the category was assigned to', () => {
    it('the channel’s last live assignment re-projects the whole channel and records it has none', async () => {
      const h = categoryHarness({ restrictedNow: false, known: true });
      await h.subscriber.onCategoryDeleted('cat-1');
      expect(h.indexer.categoryChannelIds).toHaveBeenCalledWith('cat-1');
      expect(h.mark.mock.calls).toEqual([
        [['p-1', 'p-2']],
        [['all-1', 'all-2', 'all-3', 'all-4'], { channelId: 'chan-1' }],
      ]);
      expect(h.recordCategoryScope).toHaveBeenCalledWith('chan-1', false);
      expect(h.onError).not.toHaveBeenCalled();
    });

    it('a channel that keeps a live assignment re-projects the subtree alone', async () => {
      const h = categoryHarness({ restrictedNow: true, known: true });
      await h.subscriber.onCategoryDeleted('cat-1');
      expect(h.indexer.channelProductIds).not.toHaveBeenCalled();
      expect(h.mark.mock.calls.map(([ids]) => ids)).toEqual([
        ['p-1', 'p-2'],
        ['p-1', 'p-2'],
      ]);
      expect(h.recordCategoryScope).toHaveBeenCalledWith('chan-1', true);
    });

    it('a failed mark records nothing and is reported under the event', async () => {
      const h = categoryHarness({
        restrictedNow: false,
        known: true,
        mark: async (_ids, options) => {
          if (options !== undefined) throw new Error('redis down');
        },
      });
      await h.subscriber.onCategoryDeleted('cat-1');
      expect(h.recordCategoryScope).not.toHaveBeenCalled();
      expect(h.onError).toHaveBeenCalledWith(
        expect.any(Error),
        'category.deleted.v1',
        expect.objectContaining({ searchIndexMarkFailed: true, channelId: 'chan-1' }),
      );
      expect(h.scope.get('chan-1')).toBe(true);
    });
  });
});
