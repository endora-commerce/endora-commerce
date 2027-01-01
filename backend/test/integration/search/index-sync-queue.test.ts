import { randomUUID } from 'node:crypto';
import { Queue, type Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { Meilisearch } from 'meilisearch';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchIndexProductsSyncedEvent, SearchReindexPort } from '@endora-commerce/contracts';
import { SalesChannel, type PlatformLogger, type SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { searchIndexerNeighbourPorts } from '../../helpers/search-indexer-ports.js';
import {
  attachRuleBySql,
  bridgeProduct,
  clearWebsiteRules,
  createChannel,
  setPriceFlags,
  websiteRules,
} from '../product_visibility_rules/website-rule-fixtures.js';
import { defineModuleWorker } from '../../../src/kernel/lifecycle/plugin-helpers.js';
import {
  SearchIndexLeaseLost,
  SearchIndexTaskFailed,
  SearchIndexer,
  indexUidFor,
} from '../../../../packages/modules/search/src/backend/services/search-indexer.js';
import {
  SEARCH_INDEX_SYNC_QUEUE,
  createQueuedSearchIndexSync,
  createRedisSearchIndexSyncStore,
  createSearchIndexSync,
  runSearchIndexSyncPass,
  type SearchIndexSync,
  type SearchIndexSyncPassDeps,
  type SearchIndexSyncStore,
} from '../../../../packages/modules/search/src/backend/services/search-index-sync.js';
import {
  createSearchIndexSyncQueue,
  startSearchIndexSyncWorker,
} from '../../../../packages/modules/search/src/backend/workers/search-index-sync-worker.js';

/**
 * Spec 202, research R-22 (T106) — `search`'s queued index updates against Postgres, Redis and a
 * live Meilisearch.
 *
 * The shared harness composes with no queue connection, so `search` writes the index inline
 * there; this file opts into the queued path by substituting the module's own `searchIndexSync`
 * registration with one built on the harness's Redis (`moduleOverrides`, the keys namespaced per
 * run), and drives the drain with `runSearchIndexSyncPass` — the command outbox's
 * `runCommandOutboxDrainTick` precedent. The membership writes are plain `addManyToChannel` /
 * `removeManyFromChannel` on an ungoverned channel: the governor token is private to
 * `product_visibility_rules`, which is off here.
 *
 * **FR-061 / Q-S1 / Q-S3** — a product leaving the channel is never shown by storefront search or
 * type-ahead once its membership change commits, while the index still holds its document: every
 * hit is hydrated through `catalogProductAvailabilityPort.filterAvailable`, which reads the live
 * membership. Only a Meilisearch count (`estimatedTotalHits`, facet counts) may include it until the
 * drain catches up.
 */

const meilisearchHost = process.env['MEILISEARCH_URL'] ?? 'http://localhost:7700';
const meilisearchKey = process.env['MEILISEARCH_API_KEY'] ?? 'devMasterKeyChangeMe';
const ADMIN = { b2b_session: 'stub-admin-session' };
const RUN = randomUUID().slice(0, 8);
const KEY_PREFIX = `search:index_sync:test:${RUN}:`;
const RETAIL = 'pl_retail';

interface LogLine {
  level: 'info' | 'warn' | 'error';
  obj: Record<string, unknown>;
  msg: string;
}

describe('search — queued index updates (spec 202, R-22) [PG]', () => {
  let h: BackendServerHandle;
  let redis: Redis;
  let store: SearchIndexSyncStore;
  let queued: SearchIndexSync;
  let client: Meilisearch;
  let membership: SalesChannelMembershipPort;
  let retail: SalesChannel;
  let retailIndex: string;
  let originalBackend: string | undefined;
  const events: SearchIndexProductsSyncedEvent[] = [];
  const lines: LogLine[] = [];
  const products: Array<{ id: string; sku: string; name: string }> = [];
  /** The phrase every product of this run carries in its name, and nothing else does. */
  const TOKEN = `qsync${RUN}`;

  const log: PlatformLogger = {
    info: (obj, msg) => void lines.push({ level: 'info', obj: obj as Record<string, unknown>, msg }),
    warn: (obj, msg) => void lines.push({ level: 'warn', obj: obj as Record<string, unknown>, msg }),
    error: (obj, msg) => void lines.push({ level: 'error', obj: obj as Record<string, unknown>, msg }),
  };

  const passDeps = (overrides: Partial<SearchIndexSyncPassDeps> = {}): SearchIndexSyncPassDeps => ({
    store,
    sync: (ids, guard) => h.search.indexer.syncProducts(h.em(), ids, undefined, guard),
    emit: (event) => void events.push(event),
    log,
    ...overrides,
  });

  const pass = (overrides: Partial<SearchIndexSyncPassDeps> = {}) => runSearchIndexSyncPass(passDeps(overrides));

  const inIndex = async (indexUid: string, productId: string): Promise<boolean> => {
    try {
      await client.index(indexUid).getDocument(productId);
      return true;
    } catch {
      return false;
    }
  };

  const pendingIds = async (): Promise<string[]> => redis.zrange(`${KEY_PREFIX}pending`, 0, -1);

  /**
   * A membership write outside a Command dispatches its event without awaiting the subscribers,
   * so a mark lands shortly after the call returns: wait for it, with a bound.
   */
  const eventually = async (condition: () => Promise<boolean>, ms = 5_000): Promise<boolean> => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (await condition()) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return condition();
  };
  const pendingAre = (ids: readonly string[]) => async (): Promise<boolean> =>
    JSON.stringify((await pendingIds()).sort()) === JSON.stringify([...ids].sort());

  const storefrontSearch = async (
    query: { token?: string; channel?: string; limit?: number; sort?: string } = {},
  ): Promise<{ skus: string[]; backend: unknown; body: unknown }> => {
    const res = await h.app.inject({
      method: 'GET',
      url:
        `/api/v1/catalog/products?limit=${query.limit ?? 50}&q=${encodeURIComponent(query.token ?? TOKEN)}` +
        (query.sort !== undefined ? `&sort=${encodeURIComponent(query.sort)}` : ''),
      headers: { 'x-sales-channel': query.channel ?? RETAIL },
    });
    expect(res.statusCode, res.body).toBe(200);
    return {
      skus: (res.json() as { data: Array<{ sku: string }> }).data.map((p) => p.sku),
      backend: res.headers['x-search-backend'],
      body: res.json(),
    };
  };

  const typeAhead = async (query: { token?: string; channel?: string } = {}): Promise<{ skus: string[]; raw: string }> => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/search/suggest?q=${encodeURIComponent(query.token ?? TOKEN)}`,
      headers: { 'x-sales-channel': query.channel ?? RETAIL },
    });
    expect(res.statusCode, res.body).toBe(200);
    return { skus: (res.json() as { data: Array<{ sku: string }> }).data.map((p) => p.sku), raw: res.body };
  };

  /** A product through the admin API (so every catalog event fires), bound to the default channel. */
  const createApiProduct = async (name: string): Promise<{ id: string; sku: string; name: string }> => {
    const sku = `QSYNC-${RUN}-${randomUUID().slice(0, 6)}`;
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/products',
      cookies: ADMIN,
      payload: { sku, type: 'simple', status: 'active', name, description: 'desc', categoryIds: [], attributeValues: {}, visibility: 'public' },
    });
    expect(created.statusCode, created.body).toBe(201);
    return { id: (created.json() as { data: { id: string } }).data.id, sku, name };
  };

  /** Wait for each id to be pending (its marks landed), then drain. */
  const markedThenPass = async (ids: readonly string[]): Promise<void> => {
    expect(
      await eventually(async () => {
        const pending = await pendingIds();
        return ids.every((id) => pending.includes(id));
      }),
      'each change marked its product',
    ).toBe(true);
    // The default-channel binding of a created product lands after the create returns.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await pass();
  };

  beforeAll(async () => {
    // The results page asks the index for a phrase only with the variable unset (see
    // `typo-tolerant-search.test.ts`); the harness pins `postgres` for every other file.
    originalBackend = process.env['CATALOG_SEARCH_BACKEND'];
    delete process.env['CATALOG_SEARCH_BACKEND'];
    process.env['MEILISEARCH_URL'] = meilisearchHost;
    process.env['MEILISEARCH_API_KEY'] = meilisearchKey;

    // The registration is substituted before the harness composes; its store is built on the
    // harness's own Redis once that exists, and reached per mark.
    const lateSync: SearchIndexSync = {
      mode: 'queued',
      // Marks made while the harness composes (its seeds) find no store yet and are dropped.
      mark: async (ids, options) => {
        if (queued !== undefined) await queued.mark(ids, options);
      },
      // A full reindex takes the drain lease of the same store (review checkpoint 4, W3).
      exclusive: (reason, work, options) =>
        queued !== undefined ? queued.exclusive(reason, work, options) : work({ isLeaseLost: () => false }),
      markSettingsDirty: async () => queued?.markSettingsDirty(),
      // Issue #2680 — the channel's category scope, kept in the same store once it exists.
      categoryScope: async (channelId) => queued?.categoryScope(channelId),
      recordCategoryScope: async (channelId, restricted) => queued?.recordCategoryScope(channelId, restricted),
      close: async () => undefined,
    };
    h = await setupBackendServer({ moduleOverrides: { searchIndexSync: lateSync } });
    store = createRedisSearchIndexSyncStore(h.redis, { keyPrefix: KEY_PREFIX });
    // No wake: this file drives the passes itself, so no BullMQ queue is built for the marks.
    queued = createQueuedSearchIndexSync({ store });
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });

    client = new Meilisearch({ host: meilisearchHost, apiKey: meilisearchKey });
    membership = (h.container.cradle as unknown as { salesChannelMembershipPort: SalesChannelMembershipPort })
      .salesChannelMembershipPort;
    retail = await h.em().findOneOrFail(SalesChannel, { code: RETAIL });
    retailIndex = indexUidFor(retail);
    // A settled index for the channel, so the documents read below are this run's writes.
    await new SearchIndexer({
      meilisearchHost,
      meilisearchApiKey: meilisearchKey,
      attributeRead: h.catalogAttributeRead,
      ...searchIndexerNeighbourPorts(h),
    }).reindexChannel(h.em(), retail);

    for (const n of [1, 2, 3]) {
      const sku = `QSYNC-${RUN}-${n}`;
      const name = `${TOKEN} probe ${n}`;
      const created = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/catalog/products',
        cookies: ADMIN,
        payload: { sku, type: 'simple', status: 'active', name, description: 'desc', categoryIds: [], attributeValues: {}, visibility: 'public' },
      });
      expect(created.statusCode, created.body).toBe(201);
      products.push({ id: (created.json() as { data: { id: string } }).data.id, sku, name });
    }
    // Creating them marked them — the create, then the default-channel binding, which lands after
    // the response. Wait for the bindings, then drain to a settled start.
    const defaultChannel = await h.em().findOneOrFail(SalesChannel, { code: 'default' });
    expect(await eventually(async () => (await store.changedChannels()).includes(defaultChannel.id))).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await pass();
    expect(await pendingIds()).toEqual([]);
    events.length = 0;
    lines.length = 0;
  }, 180_000);

  afterAll(async () => {
    await clearWebsiteRules(h);
    if (originalBackend === undefined) delete process.env['CATALOG_SEARCH_BACKEND'];
    else process.env['CATALOG_SEARCH_BACKEND'] = originalBackend;
    const keys = await redis.keys(`${KEY_PREFIX}*`);
    if (keys.length > 0) await redis.del(keys);
    redis.disconnect();
    await teardownBackendServer(h);
  });

  describe('the Redis store', () => {
    const prefix = `search:index_sync:test:${RUN}:store:`;
    let s: SearchIndexSyncStore;
    beforeAll(() => {
      s = createRedisSearchIndexSyncStore(redis, { keyPrefix: prefix });
    });
    afterAll(async () => {
      const keys = await redis.keys(`${prefix}*`);
      if (keys.length > 0) await redis.del(keys);
    });

    it('ZADD LT keeps the first-mark time; the channel is recorded with the mark', async () => {
      await s.mark(['a', 'b'], 1_000, 'ch-1');
      await s.mark(['a', 'c'], 2_000);
      await s.mark(['b'], 500);
      expect(await redis.zrange(`${prefix}pending`, 0, -1, 'WITHSCORES')).toEqual(['b', '500', 'a', '1000', 'c', '2000']);
      expect(await s.changedChannels()).toEqual(['ch-1']);
      expect(await s.oldestPendingAt()).toBe(500);
    });

    it('claim pops the oldest ids into the in-flight set with their scores; put-back keeps the older score', async () => {
      const claimed = await s.claim(2);
      expect(claimed).toEqual([
        { id: 'b', score: 500 },
        { id: 'a', score: 1_000 },
      ]);
      expect(await s.backlog()).toEqual({ pending: 1, inflight: 2 });
      // Re-marked while in flight, later: the put-back brings the older time back.
      await s.mark(['a'], 9_000);
      await s.putBack(claimed);
      expect(await redis.zrange(`${prefix}pending`, 0, -1, 'WITHSCORES')).toEqual(['b', '500', 'a', '1000', 'c', '2000']);
      expect(await s.backlog()).toEqual({ pending: 3, inflight: 0 });
    });

    it('requeueInflight moves a dead pass\'s ids back; complete drops them', async () => {
      const claimed = await s.claim(3);
      expect(claimed.map((e) => e.id)).toEqual(['b', 'a', 'c']);
      expect(await s.requeueInflight()).toBe(3);
      expect(await s.backlog()).toEqual({ pending: 3, inflight: 0 });
      const again = await s.claim(3);
      await s.complete(again.map((e) => e.id));
      expect(await s.backlog()).toEqual({ pending: 0, inflight: 0 });
    });

    it('the lease: NX, extended and released only by its token, and gone after its TTL', async () => {
      expect(await s.acquireLease('t1', 300)).toBe(true);
      expect(await s.acquireLease('t2', 300)).toBe(false);
      expect(await s.extendLease('t2', 60_000)).toBe(false);
      await s.releaseLease('t2');
      expect(await s.acquireLease('t2', 300)).toBe(false);
      expect(await s.extendLease('t1', 300)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 450));
      expect(await s.acquireLease('t2', 60_000)).toBe(true);
      await s.releaseLease('t1');
      expect(await redis.get(`${prefix}lease`)).toBe('t2');
      await s.releaseLease('t2');
      expect(await redis.get(`${prefix}lease`)).toBeNull();
    });

    it('quarantine moves in-flight ids to the poison set with the time; a later complete clears them', async () => {
      const ids = [randomUUID(), randomUUID()];
      await s.mark(ids, 10);
      const claimed = await s.claim(2);
      await s.quarantine([claimed[0]!], 4_242);
      expect(await redis.zrange(`${prefix}poison`, 0, -1, 'WITHSCORES')).toEqual([claimed[0]!.id, '4242']);
      expect(await redis.zrange(`${prefix}inflight`, 0, -1)).toEqual([claimed[1]!.id]);
      // The poison set is not backlog: it blocks nothing.
      expect(await s.backlog()).toEqual({ pending: 0, inflight: 1 });
      await s.complete([claimed[1]!.id]);
      // Marked again and written: it leaves the poison set.
      await s.mark([claimed[0]!.id], 20);
      await s.complete((await s.claim(1)).map((e) => e.id));
      expect(await redis.zcard(`${prefix}poison`)).toBe(0);
      expect(await s.backlog()).toEqual({ pending: 0, inflight: 0 });
    });

    it('the deferred-settings flag: set, seen, taken once (GETDEL)', async () => {
      expect(await s.settingsDirty()).toBe(false);
      await s.markSettingsDirty(5);
      expect(await s.settingsDirty()).toBe(true);
      expect(await s.takeSettingsDirty()).toBe(true);
      expect(await s.takeSettingsDirty()).toBe(false);
      expect(await s.settingsDirty()).toBe(false);
    });

    it('pops every changed channel at once; the retry state round-trips', async () => {
      await s.addChangedChannels(['x', 'y']);
      expect((await s.popChangedChannels()).sort()).toEqual(['ch-1', 'x', 'y']);
      expect(await s.popChangedChannels()).toEqual([]);
      await s.setRetryState({ attempt: 3, notBefore: 42 });
      expect(await s.retryState()).toEqual({ attempt: 3, notBefore: 42 });
      await s.setRetryState({ attempt: 4, notBefore: 43, head: 'h', headFailures: 2 });
      expect(await s.retryState()).toEqual({ attempt: 4, notBefore: 43, head: 'h', headFailures: 2 });
      await s.clearRetryState();
      expect(await s.retryState()).toBeNull();
    });
  });

  it('a pass that loses its lease mid-batch leaves the batch in flight; the next holder re-queues and writes it', async () => {
    const prefix = `search:index_sync:test:${RUN}:lease-lost:`;
    const s = createRedisSearchIndexSyncStore(redis, { keyPrefix: prefix });
    const ids = [randomUUID(), randomUUID()];
    try {
      await s.mark(ids, 1_000);
      const beats: Array<() => void> = [];
      const seen: boolean[] = [];
      const first = await runSearchIndexSyncPass(
        passDeps({
          store: s,
          heartbeat: (beat) => {
            beats.push(beat);
            return () => undefined;
          },
          sync: async (_ids, guard) => {
            seen.push(guard!.isLeaseLost());
            // Another pass takes the lease (ours expired under a stall), and our next beat finds out.
            await redis.set(`${prefix}lease`, 'other-holder', 'PX', 60_000);
            for (const beat of beats) beat();
            const deadline = Date.now() + 2_000;
            while (!guard!.isLeaseLost() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
            seen.push(guard!.isLeaseLost());
            throw new SearchIndexLeaseLost();
          },
        }),
      );
      expect(seen).toEqual([false, true]);
      expect(first).toMatchObject({ status: 'ran', drained: 0 });
      // Neither completed nor put back.
      expect((await redis.zrange(`${prefix}inflight`, 0, -1)).sort()).toEqual([...ids].sort());
      expect(await redis.zcard(`${prefix}pending`)).toBe(0);
      expect(await s.retryState()).toBeNull();
      // Our release left the other holder's lease alone.
      expect(await redis.get(`${prefix}lease`)).toBe('other-holder');
      expect(lines.some((l) => l.level === 'error' && l.obj['searchIndexSyncLeaseLost'] === true)).toBe(true);

      // The other holder ends; the next pass re-queues the abandoned batch first and writes it.
      await redis.del(`${prefix}lease`);
      const written: string[][] = [];
      const second = await runSearchIndexSyncPass(passDeps({ store: s, sync: async (batch) => void written.push([...batch]) }));
      expect(second).toMatchObject({ status: 'ran', drained: 2, pending: 0 });
      expect(written.flat().sort()).toEqual([...ids].sort());
    } finally {
      const keys = await redis.keys(`${prefix}*`);
      if (keys.length > 0) await redis.del(keys);
    }
  }, 30_000);

  it('an addManyToChannel on an ungoverned channel is not in the index after the call, and is after one pass', async () => {
    const ids = products.map((p) => p.id);
    for (const id of ids) expect(await inIndex(retailIndex, id), 'not a member of the retail channel yet').toBe(false);

    await membership.addManyToChannel(retail.id, 'product', ids);

    expect(await eventually(pendingAre(ids)), 'each membership change marked its product').toBe(true);
    for (const id of ids) expect(await inIndex(retailIndex, id), 'the membership change wrote no document').toBe(false);

    const result = await pass();
    expect(result).toMatchObject({ status: 'ran', drained: 3, pending: 0, poisoned: 0 });
    for (const id of ids) expect(await inIndex(retailIndex, id)).toBe(true);
    // The drain announced the channel the membership change named, once the set was empty.
    const retailAnnouncements = events.filter((e) => e.channelIds.includes(retail.id));
    expect(retailAnnouncements.map((e) => e.channelIds)).toEqual([[retail.id]]);
    expect(retailAnnouncements[0]!.productCount).toBe(3);

    const page = await storefrontSearch();
    expect(page.backend).toBe('meilisearch');
    expect(page.skus.sort()).toEqual(products.map((p) => p.sku).sort());
    // The positive control of the type-ahead assertions below: it finds them too.
    expect((await typeAhead()).skus.sort()).toEqual(products.map((p) => p.sku).sort());
  }, 60_000);

  it('FR-061: an evicted product is never returned by storefront search or type-ahead after the removal commits, before the pass', async () => {
    const evicted = products[0]!;
    await membership.removeManyFromChannel(retail.id, 'product', [evicted.id]);

    // The index still holds the document: the pass has not run.
    expect(await eventually(pendingAre([evicted.id]))).toBe(true);
    expect(await inIndex(retailIndex, evicted.id), 'the document is still in the index').toBe(true);
    const raw = await client.index(retailIndex).search(TOKEN, { limit: 50 });
    expect(raw.hits.map((hit) => hit['id'])).toContain(evicted.id);

    // The results page: no hit, no name, no price, no URL of the evicted product.
    const page = await storefrontSearch();
    expect(page.backend).toBe('meilisearch');
    expect(page.skus).not.toContain(evicted.sku);
    expect(page.skus.sort()).toEqual(products.slice(1).map((p) => p.sku).sort());
    expect(JSON.stringify(page.body)).not.toContain(evicted.name);
    expect(JSON.stringify(page.body)).not.toContain(evicted.id);

    // The type-ahead: the same, while it still finds the two that stayed.
    const popup = await typeAhead();
    expect(popup.skus.sort()).toEqual(products.slice(1).map((p) => p.sku).sort());
    expect(popup.skus).not.toContain(evicted.sku);
    expect(popup.raw).not.toContain(evicted.name);
    expect(popup.raw).not.toContain(evicted.id);

    // The residual Q-S3 accepts: a Meilisearch count may still include it until the drain catches up.
    expect(raw.estimatedTotalHits).toBeGreaterThanOrEqual(3);

    await pass();
    expect(await inIndex(retailIndex, evicted.id), 'the drain deleted the document').toBe(false);
    expect(await inIndex(retailIndex, products[1]!.id)).toBe(true);
  }, 60_000);

  it('removeManyFromChannel deletes the documents once a pass runs', async () => {
    const rest = products.slice(1).map((p) => p.id);
    await membership.removeManyFromChannel(retail.id, 'product', rest);
    expect(await eventually(pendingAre(rest))).toBe(true);
    for (const id of rest) expect(await inIndex(retailIndex, id)).toBe(true);
    await pass();
    for (const id of rest) expect(await inIndex(retailIndex, id)).toBe(false);
  }, 60_000);

  it('a product update re-indexes the product after a pass, not before', async () => {
    const product = products[1]!;
    const defaultIndex = indexUidFor(await h.em().findOneOrFail(SalesChannel, { code: 'default' }));
    const before = (await client.index(defaultIndex).getDocument(product.id)) as { texts: Record<string, { name: string }> };
    const renamed = `${TOKEN} renamed`;
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/catalog/products/${product.id}`,
      cookies: ADMIN,
      payload: { name: renamed },
    });
    expect(res.statusCode, res.body).toBe(200);
    const announcedBefore = events.length;

    expect(await eventually(pendingAre([product.id]))).toBe(true);
    const unchanged = (await client.index(defaultIndex).getDocument(product.id)) as { texts: Record<string, { name: string }> };
    expect(unchanged.texts).toEqual(before.texts);

    await pass();
    const after = (await client.index(defaultIndex).getDocument(product.id)) as { texts: Record<string, { name: string }> };
    expect(Object.values(after.texts).map((t) => t.name)).toContain(renamed);
    // A stretch of product edits names no channel: nothing announced.
    expect(events).toHaveLength(announcedBefore);
  }, 60_000);

  it('Meilisearch unreachable: the ids are kept and the error log carries the Meilisearch detail', async () => {
    const product = products[2]!;
    const unreachable = new SearchIndexer({
      meilisearchHost: 'http://127.0.0.1:1',
      meilisearchApiKey: meilisearchKey,
      attributeRead: h.catalogAttributeRead,
      ...searchIndexerNeighbourPorts(h),
    });
    await queued.mark([product.id]);
    lines.length = 0;

    const result = await pass({ sync: (ids) => unreachable.syncProducts(h.em(), ids) });

    expect(result).toMatchObject({ status: 'ran', drained: 0, pending: 1 });
    expect(await pendingIds()).toEqual([product.id]);
    const error = lines.find((l) => l.level === 'error');
    expect(error?.obj).toMatchObject({ module: 'search', queue: SEARCH_INDEX_SYNC_QUEUE, productIds: [product.id], attempt: 1 });
    const detail = error?.obj['error'] as { name: string; message: string; cause?: { message?: string } };
    expect(detail.name).toBe('MeilisearchRequestError');
    expect(detail.message).toContain('127.0.0.1:1');
    expect(detail.cause, 'the network error under the client error is kept').toBeDefined();
    expect(error?.obj, 'the cause is logged once, under error').not.toHaveProperty('cause');

    // The back-off holds the next pass; once it has passed, a reachable engine drains the id.
    expect((await pass()).status).toBe('backoff');
    await redis.del(`${KEY_PREFIX}retry_at`);
    await pass();
    expect(await pendingIds()).toEqual([]);
  }, 60_000);

  it('with search off nothing is marked, and the worker\'s work gate leaves the job waiting', async () => {
    const product = products[2]!;
    const workerPrefix = `search-index-sync-test-${RUN}`;
    const workerKeys = `search:index_sync:test:${RUN}:worker:`;
    const workerStore = createRedisSearchIndexSyncStore(redis, { keyPrefix: workerKeys });
    const workerSynced: string[][] = [];
    const W1 = randomUUID();
    const W2 = randomUUID();
    const closers: Array<() => Promise<void>> = [];
    let worker: Worker | undefined;
    const queue = new Queue(SEARCH_INDEX_SYNC_QUEUE, { connection: redis, prefix: workerPrefix });
    const completed: string[] = [];
    try {
      expect(
        await startSearchIndexSyncWorker({
          runWorkers: true,
          moduleQueueRedis: redis,
          queuePrefix: workerPrefix,
          keyPrefix: workerKeys,
          sync: async (ids) => void workerSynced.push([...ids]),
          emit: () => undefined,
          log,
          attach: (built) => {
            worker = defineModuleWorker('search', built);
            built.on('completed', (job) => void completed.push(job.id ?? ''));
          },
          onClose: (close) => closers.push(close),
        }),
      ).toBe(true);

      let job: { id?: string | undefined } = {};
      await withModuleOff('search', 'deactivated', async () => {
        // A product write while off: the gated subscriptions do not run, so nothing is marked.
        const res = await h.app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/catalog/products/${product.id}`,
          cookies: ADMIN,
          payload: { name: `${TOKEN} edited while off` },
        });
        expect(res.statusCode, res.body).toBe(200);
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(await pendingIds(), 'search off marks nothing').toEqual([]);

        // A job taken while off is refused before the pass runs and left waiting.
        await workerStore.mark([W1], Date.now());
        job = await queue.add('tick', {});
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        expect(completed).not.toContain(job.id);
        expect(workerSynced).toEqual([]);
        expect(await workerStore.backlog()).toEqual({ pending: 1, inflight: 0 });
      });

      const until = async (condition: () => Promise<boolean> | boolean, ms: number): Promise<boolean> => {
        const deadline = Date.now() + ms;
        while (Date.now() < deadline) {
          if (await condition()) return true;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return condition();
      };
      // Back on: the waiting job (or the next tick) drains what was pending.
      expect(await until(async () => (await workerStore.backlog()).pending === 0, 60_000)).toBe(true);
      expect(workerSynced.flat()).toContain(W1);

      // The production factory: a mark on a queue connection is queued, and its wake — the one
      // deduplicated delayed job — makes the worker drain it well before the 10 s tick.
      const production = createSearchIndexSync({
        moduleQueueRedis: redis,
        sync: async () => {
          throw new Error('a queued mark never writes inline');
        },
        log,
        queuePrefix: workerPrefix,
        keyPrefix: workerKeys,
        openQueue: (connection, prefix) => createSearchIndexSyncQueue(connection, prefix),
      });
      closers.push(() => production.close());
      expect(production.mode).toBe('queued');
      const markedAt = Date.now();
      await production.mark([W2]);
      expect(await workerStore.backlog()).toEqual({ pending: 1, inflight: 0 });
      expect(await until(async () => workerSynced.flat().includes(W2), 9_000), 'the wake ran a pass').toBe(true);
      expect(Date.now() - markedAt).toBeLessThan(9_000);
    } finally {
      for (const close of closers) await close();
      await worker?.close();
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close();
      const keys = await redis.keys(`${workerKeys}*`);
      if (keys.length > 0) await redis.del(keys);
    }
  }, 120_000);

  it('W3: an eviction drained during a full reindex is not re-added — the reindex holds the drain lease', async () => {
    const product = await createApiProduct(`${TOKEN} reindex probe`);
    await membership.addManyToChannel(retail.id, 'product', [product.id]);
    await markedThenPass([product.id]);
    expect(await inIndex(retailIndex, product.id)).toBe(true);

    // Pause the module's own reindex after it has read the retail channel and before it writes it.
    const indexer = h.search.indexer as unknown as {
      awaitTask: (task: unknown, what: string, tolerate?: readonly string[]) => Promise<void>;
    };
    const original = indexer.awaitTask;
    let reached!: () => void;
    const atWipe = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    indexer.awaitTask = async function (this: unknown, task, what, tolerate) {
      if (what === `wipe of ${retailIndex}`) {
        reached();
        await gate;
      }
      return original.call(this, task, what, tolerate);
    };
    try {
      const reindexing = h.search.reindexWorker.reindex({ waitMs: 0 });
      await atWipe;

      // The eviction commits while the reindex holds what it read before it.
      await membership.removeManyFromChannel(retail.id, 'product', [product.id]);
      expect(await eventually(async () => (await pendingIds()).includes(product.id))).toBe(true);
      // A drain pass cannot write beside the reindex: the lease is the reindex's.
      expect((await pass()).status).toBe('leased_elsewhere');

      release();
      await reindexing;
      // The reindex wrote the state it read before the eviction …
      expect(await inIndex(retailIndex, product.id), 'the reindex pushed what it had read').toBe(true);
      // … and the eviction, still pending, drains after it: the newer state is the last written.
      expect(await pendingIds()).toContain(product.id);
      expect((await pass()).status).toBe('ran');
      expect(await inIndex(retailIndex, product.id), 'the eviction was re-added by the reindex').toBe(false);
    } finally {
      indexer.awaitTask = original;
      release();
    }
  }, 120_000);

  it('W5: an attribute change while the drain holds the lease defers the settings rewrite durably; the next pass applies it', async () => {
    await store.acquireLease('a-running-pass', 60_000);
    try {
      // Waits its 10 s for the lease, then records the rewrite as due instead of dropping it.
      await h.search.subscriber.onAttributeUpdated();
      expect(await redis.exists(`${KEY_PREFIX}settings_dirty`)).toBe(1);
    } finally {
      await redis.del(`${KEY_PREFIX}lease`);
    }
    let applied = 0;
    const result = await pass({
      refreshSettings: async (guard) => {
        applied += 1;
        return h.search.indexer.refreshAttributeSettings(h.em(), guard);
      },
    });
    expect(result.status).toBe('ran');
    expect(applied).toBe(1);
    expect(await redis.exists(`${KEY_PREFIX}settings_dirty`)).toBe(0);
  }, 60_000);

  it('FR-061 through the governed path: a website rule evicts a product; storefront search and type-ahead stop showing it at commit, before the pass', async () => {
    const tokenG = `qsyncg${RUN}`;
    const channelId = await createChannel(h, 'qsync-gov');
    const channel = await h.em().findOneOrFail(SalesChannel, { id: channelId });
    const product = await createApiProduct(`${tokenG} governed probe`);
    await markedThenPass([product.id]);
    await setPriceFlags(h, 'PLN', { [product.id]: true });
    await bridgeProduct(h, channelId, product.id);
    // A settled index for the channel, carrying the product (positive control below).
    await new SearchIndexer({
      meilisearchHost,
      meilisearchApiKey: meilisearchKey,
      attributeRead: h.catalogAttributeRead,
      ...searchIndexerNeighbourPorts(h),
    }).reindexChannel(h.em(), channel);
    const governedIndex = indexUidFor(channel);
    await attachRuleBySql(h, [channelId]);

    // Positive control: governed, admitted, found by both search surfaces.
    const before = await storefrontSearch({ token: tokenG, channel: channel.code });
    expect(before.backend).toBe('meilisearch');
    expect(before.skus).toEqual([product.sku]);
    expect((await typeAhead({ token: tokenG, channel: channel.code })).skus).toEqual([product.sku]);

    // The product stops matching the rule; the governor evicts it (the website-rule reconcile).
    await setPriceFlags(h, 'PLN', { [product.id]: false });
    const reconciled = await websiteRules(h).reconcileAll();
    expect(reconciled.changed).toBeGreaterThanOrEqual(1);
    expect(await eventually(async () => (await pendingIds()).includes(product.id)), 'the eviction marked the product').toBe(true);

    // Committed, not yet drained: the index still holds it …
    expect(await inIndex(governedIndex, product.id)).toBe(true);
    // … and neither surface shows it — no hit, no name, no URL.
    const page = await storefrontSearch({ token: tokenG, channel: channel.code });
    expect(page.backend).toBe('meilisearch');
    expect(page.skus).toEqual([]);
    expect(JSON.stringify(page.body)).not.toContain(product.name);
    const popup = await typeAhead({ token: tokenG, channel: channel.code });
    expect(popup.skus).toEqual([]);
    expect(popup.raw).not.toContain(product.name);

    await pass();
    expect(await inIndex(governedIndex, product.id), 'the drain deleted the document').toBe(false);
  }, 120_000);

  it('an organisation merge: reindexProducts marks, a pass writes the current document', async () => {
    const product = await createApiProduct(`${TOKEN} merge probe`);
    await markedThenPass([product.id]);
    expect(await inIndex(retailIndex, product.id)).toBe(false);
    // A write that announces no per-product event — what a merge does to a product's channel.
    await bridgeProduct(h, retail.id, product.id);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await pendingIds()).not.toContain(product.id);

    const port = (h.container.cradle as unknown as { searchReindexPort: SearchReindexPort }).searchReindexPort;
    await port.reindexProducts([product.id]);
    expect(await pendingIds(), 'reindexProducts marked, and wrote nothing').toContain(product.id);
    expect(await inIndex(retailIndex, product.id)).toBe(false);

    await pass();
    const document = (await client.index(retailIndex).getDocument(product.id)) as { id: string; sku: string };
    expect(document).toMatchObject({ id: product.id, sku: product.sku });
    await membership.removeManyFromChannel(retail.id, 'product', [product.id]);
    await markedThenPass([product.id]);
  }, 60_000);

  it('product.archived.v1 and product.deleted.v1 reach the drain through the module subscriptions', async () => {
    const defaultIndex = indexUidFor(await h.em().findOneOrFail(SalesChannel, { code: 'default' }));
    const archived = await createApiProduct(`${TOKEN} archive probe`);
    const deleted = await createApiProduct(`${TOKEN} delete probe`);
    await markedThenPass([archived.id, deleted.id]);
    expect(await inIndex(defaultIndex, archived.id)).toBe(true);
    expect(await inIndex(defaultIndex, deleted.id)).toBe(true);

    const archive = await h.app.inject({ method: 'POST', url: `/api/v1/admin/catalog/products/${archived.id}/archive`, cookies: ADMIN });
    expect(archive.statusCode, archive.body).toBe(200);
    const remove = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/catalog/products/${deleted.id}`, cookies: ADMIN });
    expect(remove.statusCode, remove.body).toBeLessThan(300);

    expect(await eventually(pendingAre([archived.id, deleted.id])), 'both events marked their product').toBe(true);
    expect(await inIndex(defaultIndex, archived.id), 'nothing written before the pass').toBe(true);
    expect(await inIndex(defaultIndex, deleted.id)).toBe(true);
    await pass();
    expect(await inIndex(defaultIndex, archived.id)).toBe(false);
    expect(await inIndex(defaultIndex, deleted.id)).toBe(false);
  }, 60_000);

  it('Q-S3, pinned as it is: a storefront page may come back shorter than its limit while an evicted document awaits the pass', async () => {
    const tokenD = `qsyncd${RUN}`;
    const made: Array<{ id: string; sku: string; name: string }> = [];
    for (const letter of ['a', 'b', 'c', 'd']) made.push(await createApiProduct(`${tokenD} ${letter}`));
    await membership.addManyToChannel(retail.id, 'product', made.map((p) => p.id));
    await markedThenPass(made.map((p) => p.id));
    const page = async () => storefrontSearch({ token: tokenD, limit: 3, sort: 'name' });
    expect((await page()).skus).toEqual(made.slice(0, 3).map((p) => p.sku));

    // Evict the first by name: the index still ranks it in the first three.
    await membership.removeManyFromChannel(retail.id, 'product', [made[0]!.id]);
    expect(await eventually(async () => (await pendingIds()).includes(made[0]!.id))).toBe(true);
    const short = await page();
    // Three visible products remain, and the page holds two: hydration dropped the evicted hit
    // and nothing back-fills the gap (accepted, Q-S3) — this pins it, it does not endorse it.
    expect(short.skus).toEqual([made[1]!.sku, made[2]!.sku]);
    expect((short.body as { pagination?: { hasMore?: boolean } }).pagination?.hasMore).toBe(true);

    await pass();
    expect((await page()).skus).toEqual(made.slice(1, 4).map((p) => p.sku));
    await membership.removeManyFromChannel(retail.id, 'product', made.slice(1).map((p) => p.id));
    await markedThenPass(made.slice(1).map((p) => p.id));
  }, 120_000);

  /**
   * Review checkpoint 4 — QA's probe of the drain pass against the **real** Redis store, kept as
   * a test. `search-index-sync.test.ts` drives the pass over an in-memory mirror of the store;
   * these prove the mirror's claims hold for the Lua scripts and `ZADD … LT` themselves. `sync`
   * is a stand-in: no Postgres read, no Meilisearch write.
   */
  describe('the pass against the real Redis store', () => {
    const ID = (): string => randomUUID();
    let probeStore: SearchIndexSyncStore;
    const prefix = `search:index_sync:test:${RUN}:pass:`;
    const probeEvents: SearchIndexProductsSyncedEvent[] = [];
    const probeLog = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as PlatformLogger;

    const probeDeps = (
      sync: SearchIndexSyncPassDeps['sync'],
      extra: Partial<SearchIndexSyncPassDeps> = {},
    ): SearchIndexSyncPassDeps => ({
      store: probeStore,
      sync,
      emit: (event) => void probeEvents.push(event),
      log: probeLog,
      enterScope: (_reason, run) => run(),
      heartbeat: () => () => undefined,
      ...extra,
    });

    const probeClean = async (): Promise<void> => {
      const keys = await redis.keys(`${prefix}*`);
      if (keys.length > 0) await redis.del(keys);
      probeEvents.length = 0;
    };

    beforeAll(() => {
      probeStore = createRedisSearchIndexSyncStore(redis, { keyPrefix: prefix });
    });
    beforeEach(probeClean);
    afterAll(probeClean);

    it('a re-mark while in flight survives the complete and is written by the next batch; no channel is announced early', async () => {
      const [a, b] = [ID(), ID()];
      await probeStore.mark([a, b], 1_000, 'ch1');
      const seen: string[][] = [];
      let first = true;
      const result = await runSearchIndexSyncPass(
        probeDeps(async (ids) => {
          seen.push([...ids]);
          if (first) {
            first = false;
            await probeStore.mark([a], 2_000, 'ch2');
          }
        }),
      );
      expect(result.pending).toBe(0);
      expect(probeEvents).toHaveLength(1);
      expect([...probeEvents[0]!.channelIds].sort()).toEqual(['ch1', 'ch2']);
      expect(seen.map((batch) => [...batch].sort())).toEqual([[a, b].sort(), [a]]);
    });

    it('a crashed pass: its in-flight ids and its stale lease are recovered by the next holder', async () => {
      const [x, y] = [ID(), ID()];
      await probeStore.mark([x, y], 1_000, 'chX');
      await probeStore.acquireLease('dead', 150);
      await probeStore.claim(10); // the pass died here
      expect(await probeStore.backlog()).toEqual({ pending: 0, inflight: 2 });
      expect((await runSearchIndexSyncPass(probeDeps(async () => undefined))).status).toBe('leased_elsewhere');
      await new Promise((resolve) => setTimeout(resolve, 250));
      const synced: string[][] = [];
      const result = await runSearchIndexSyncPass(probeDeps(async (ids) => void synced.push([...ids])));
      expect(synced.flat().sort()).toEqual([x, y].sort());
      expect(result.pending).toBe(0);
      expect(probeEvents.map((e) => e.channelIds)).toEqual([['chX']]);
    });

    it('a refused document: only that product is quarantined, the others complete, nothing is left in flight', async () => {
      const good = [ID(), ID(), ID(), ID()];
      const bad = ID();
      await probeStore.mark([good[0]!, good[1]!, bad, good[2]!, good[3]!], 1_000);
      const written: string[] = [];
      const result = await runSearchIndexSyncPass(
        probeDeps(async (ids) => {
          if (ids.includes(bad)) {
            throw new SearchIndexTaskFailed({
              taskUid: 1,
              what: 'addDocuments',
              status: 'failed',
              meilisearchError: { type: 'invalid_request', code: 'invalid_document_fields', message: 'm', link: 'l' },
              indexUid: 'idx',
            });
          }
          written.push(...ids);
        }),
      );
      expect(written.sort()).toEqual([...good].sort());
      expect(result.poisoned).toBe(1);
      expect(await probeStore.backlog()).toEqual({ pending: 0, inflight: 0 });
      expect(await redis.zrange(`${prefix}poison`, 0, -1)).toEqual([bad]);
    });

    it('an engine fault: every id back with its oldest score, the back-off doubles, nothing bisected', async () => {
      const [e1, e2] = [ID(), ID()];
      await probeStore.mark([e1, e2], 1_000);
      const calls: string[][] = [];
      const sync = async (ids: readonly string[]): Promise<never> => {
        calls.push([...ids]);
        throw new Error('boom');
      };
      const t = 5_000_000;
      const result = await runSearchIndexSyncPass(probeDeps(sync, { now: () => t }));
      expect(calls.map((batch) => [...batch].sort())).toEqual([[e1, e2].sort()]);
      expect(await probeStore.backlog()).toEqual({ pending: 2, inflight: 0 });
      expect(await probeStore.oldestPendingAt()).toBe(1_000);
      expect(await probeStore.retryState()).toMatchObject({ attempt: 1, notBefore: t + 2_000, headFailures: 1 });
      expect((await runSearchIndexSyncPass(probeDeps(sync, { now: () => t + 1 }))).status).toBe('backoff');
      await runSearchIndexSyncPass(probeDeps(sync, { now: () => t + 2_001 }));
      expect((await probeStore.retryState())!.attempt).toBe(2);
      expect(result.status).toBe('ran');
      expect(await redis.zcard(`${prefix}poison`)).toBe(0);
    });

    it('a put-back keeps the older score although the product was re-marked, later, while in flight', async () => {
      const [p, q] = [ID(), ID()];
      await probeStore.mark([p, q], 1_000);
      const result = await runSearchIndexSyncPass(
        probeDeps(async () => {
          // A write commits during the batch: the product is re-marked with a newer time …
          await probeStore.mark([p], 9_000);
          // … and the batch fails on the engine.
          throw new Error('engine down');
        }),
      );
      expect(result).toMatchObject({ status: 'ran', drained: 0, pending: 2 });
      // `ZADD … LT`: the first-mark time survives, so the lag the pending set shows is the true one.
      expect(await redis.zrange(`${prefix}pending`, 0, -1, 'WITHSCORES')).toEqual(
        [p, q].sort().flatMap((id) => [id, '1000']),
      );
      expect(await probeStore.backlog()).toEqual({ pending: 2, inflight: 0 });
    });

    it('two drainers racing for one set: one drains, the other stands aside, every id is written exactly once', async () => {
      const ids = Array.from({ length: 1_200 }, ID);
      await probeStore.mark(ids, 1_000);
      const writes = new Map<string, number>();
      const sync = async (batch: readonly string[]): Promise<void> => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        for (const id of batch) writes.set(id, (writes.get(id) ?? 0) + 1);
      };
      const [one, two] = await Promise.all([runSearchIndexSyncPass(probeDeps(sync)), runSearchIndexSyncPass(probeDeps(sync))]);
      expect([one.status, two.status].sort()).toEqual(['leased_elsewhere', 'ran']);
      expect(writes.size).toBe(ids.length);
      expect([...writes.values()].every((n) => n === 1)).toBe(true);
      expect(await probeStore.backlog()).toEqual({ pending: 0, inflight: 0 });
      expect(await redis.get(`${prefix}lease`)).toBeNull();
    });
  });
});
