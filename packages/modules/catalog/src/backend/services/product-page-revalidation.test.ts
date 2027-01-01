import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import {
  PRODUCT_PAGE_CHANGE_EVENTS,
  ProductPageRevalidation,
  LISTINGS_DROP_INTERVAL_MS,
  REVALIDATION_DEBOUNCE_MS,
  REVALIDATION_MAX_PENDING,
  REVALIDATION_MAX_CHANNELS,
  governedChannelIdsSource,
  indexSyncedHandler,
  productPageChangeHandler,
} from './product-page-revalidation.js';

/**
 * Feature 163 (T155 finding CACHE-1; security review M2, code review m1–m3) — after
 * a committed write that can change whether or where a product is available, the
 * storefront's cached product-page reads of that product are dropped by tag: every
 * key they may have been asked by (the product id, its slug, its URL keys and its
 * former keys). Next keeps only a `200`, so without this a product switched off
 * went on showing.
 *
 * A short trailing debounce gathers a bulk operation's announcements into one call;
 * the pending set is capped, and past the cap the shared tag is dropped once. One
 * call is in flight at a time, so a hung storefront cannot grow a queue behind it.
 * Best-effort: nothing here may fail the write.
 */

const P1 = '00000000-0000-4000-8000-0000000000a1';
const P2 = '00000000-0000-4000-8000-0000000000a2';
const tag = (key: string): string => `catalog:product:${key}`;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function rig(keys: Record<string, string[]> = {}) {
  const revalidate = vi.fn(async (_tags: string[]) => undefined);
  const keysOf = vi.fn(async (ids: readonly string[]) => ids.flatMap((id) => keys[id] ?? []));
  const warn = vi.fn();
  const revalidation = new ProductPageRevalidation({
    revalidator: { enabled: true, revalidate },
    keysOf,
    log: { warn },
  });
  return { revalidation, revalidate, keysOf, warn };
}

/** Lets the debounce elapse and the batch it sent settle. */
async function settle(revalidation: ProductPageRevalidation): Promise<void> {
  await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS * 10);
  await revalidation.idle();
}

const tagsOf = (revalidate: ReturnType<typeof vi.fn>): string[] =>
  revalidate.mock.calls.flatMap(([tags]) => tags as string[]).sort();

describe('ProductPageRevalidation', () => {
  it('drops the reads asked by the product’s id, slug, URL keys and former keys', async () => {
    const { revalidation, revalidate } = rig({ [P1]: ['wiertarka', 'drill', 'old-drill'] });
    revalidation.productChanged(P1);
    await settle(revalidation);
    expect(tagsOf(revalidate)).toEqual([tag(P1), tag('drill'), tag('old-drill'), tag('wiertarka')].sort());
  });

  it('gathers announcements that arrive apart, within the debounce, into one call', async () => {
    const { revalidation, revalidate, keysOf } = rig({ [P1]: ['a'], [P2]: ['b'] });
    revalidation.productChanged(P1);
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS / 2);
    revalidation.productChanged(P2);
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS / 2);
    revalidation.productChanged(P1);
    expect(revalidate).not.toHaveBeenCalled();
    await settle(revalidation);
    expect(keysOf).toHaveBeenCalledTimes(1);
    expect(keysOf.mock.calls[0]?.[0]).toEqual([P1, P2]);
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(tagsOf(revalidate)).toEqual([tag(P1), tag(P2), tag('a'), tag('b')].sort());
  });

  it('sends more than one call when a batch carries more than 200 tags', async () => {
    const many = Array.from({ length: 250 }, (_, i) => `key-${i}`);
    const { revalidation, revalidate } = rig({ [P1]: many });
    revalidation.productChanged(P1);
    await settle(revalidation);
    expect(revalidate).toHaveBeenCalledTimes(2);
    expect(revalidate.mock.calls[0]?.[0]).toHaveLength(200);
    expect(tagsOf(revalidate)).toHaveLength(251);
  });

  it('past the pending cap, drops the shared tag once instead of reading every key', async () => {
    const { revalidation, revalidate, keysOf } = rig();
    for (let i = 0; i <= REVALIDATION_MAX_PENDING; i += 1) {
      revalidation.productChanged(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    }
    await settle(revalidation);
    expect(keysOf).not.toHaveBeenCalled();
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(revalidate.mock.calls[0]?.[0]).toEqual(['catalog:product']);
  });

  it('a deleted product drops its own keys and the former keys its announcement carries', async () => {
    const { revalidation, revalidate } = rig({ [P1]: ['drill'] });
    revalidation.productRemoved(P1, ['old-drill']);
    await settle(revalidation);
    expect(tagsOf(revalidate)).toEqual([tag(P1), tag('drill'), tag('old-drill')].sort());
  });

  it('a deleted product whose keys cannot be read drops the shared tag', async () => {
    const { revalidation, revalidate, keysOf, warn } = rig();
    keysOf.mockRejectedValueOnce(new Error('db down'));
    revalidation.productRemoved(P1, []);
    await settle(revalidation);
    expect(revalidate.mock.calls.flatMap(([tags]) => tags as string[])).toContain('catalog:product');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a changed product whose keys cannot be read still drops its id’s reads, and logs it', async () => {
    const { revalidation, revalidate, keysOf, warn } = rig();
    keysOf.mockRejectedValueOnce(new Error('db down'));
    revalidation.productChanged(P1);
    await settle(revalidation);
    expect(tagsOf(revalidate)).toEqual([tag(P1)]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('keeps one call in flight: announcements during a hung call wait for it, then go in one batch', async () => {
    let release: () => void = () => undefined;
    const revalidate = vi.fn(
      (_tags: string[]) =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const revalidation = new ProductPageRevalidation({
      revalidator: { enabled: true, revalidate },
      keysOf: async () => [],
    });
    revalidation.productChanged(P1);
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS * 10);
    expect(revalidate).toHaveBeenCalledTimes(1);
    revalidation.productChanged(P2);
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS * 10);
    revalidation.productChanged(P1);
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS * 10);
    expect(revalidate).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS * 10);
    expect(revalidate).toHaveBeenCalledTimes(2);
    expect([...(revalidate.mock.calls[1]?.[0] ?? [])].sort()).toEqual([tag(P1), tag(P2)].sort());
    release();
    await revalidation.idle();
  });

  it('a storefront that refuses the call is logged by the real revalidator, and never reaches the write', async () => {
    const warn = vi.fn();
    const fetchFn = vi.fn(async () => new Response(null, { status: 401 }));
    const revalidator = new StorefrontRevalidator({
      baseUrl: 'http://storefront',
      secret: 's',
      fetchFn: fetchFn as unknown as typeof fetch,
      logger: { warn },
    });
    const revalidation = new ProductPageRevalidation({ revalidator, keysOf: async () => [] });
    revalidation.productChanged(P1);
    await settle(revalidation);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ status: 401 }), expect.any(String));
  });

  it('guards a revalidator that rejects instead of swallowing: logged, never thrown', async () => {
    const { revalidation, revalidate, warn } = rig();
    revalidate.mockRejectedValueOnce(new Error('unreachable'));
    revalidation.productChanged(P1);
    await expect(settle(revalidation)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('leaves out a tag Next would drop for its length', async () => {
    const { revalidation, revalidate } = rig({ [P1]: ['k'.repeat(300)] });
    revalidation.productChanged(P1);
    await settle(revalidation);
    expect(tagsOf(revalidate)).toEqual([tag(P1)]);
  });

  it('never holds the process open: the debounce timer is unref’d', async () => {
    vi.useRealTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    let handle: NodeJS.Timeout | undefined;
    try {
      const { revalidation } = rig();
      revalidation.productChanged(P1);
      handle = setTimeoutSpy.mock.results.at(-1)?.value as NodeJS.Timeout;
      expect(handle.hasRef()).toBe(false);
    } finally {
      clearTimeout(handle);
      setTimeoutSpy.mockRestore();
    }
  });

  it('reads nothing and asks nothing while the storefront revalidator is not configured', async () => {
    const revalidate = vi.fn();
    const keysOf = vi.fn();
    const revalidation = new ProductPageRevalidation({ revalidator: { enabled: false, revalidate }, keysOf });
    revalidation.productChanged(P1);
    revalidation.productRemoved(P1, []);
    await settle(revalidation);
    expect(keysOf).not.toHaveBeenCalled();
    expect(revalidate).not.toHaveBeenCalled();
  });
});

/**
 * Feature 172 (FR-035, research R-9) — a saved product content value drops the
 * product's cached storefront pages, so the next load shows it. It does so on
 * its own event, `product.content.updated.v1`, which nothing re-indexes on.
 */
describe('product page change subscriptions', () => {
  it('include a new product and product.content.updated.v1 beside the availability events', () => {
    expect([...PRODUCT_PAGE_CHANGE_EVENTS].sort()).toEqual(
      ['product.archived.v1', 'product.created.v1', 'product.content.updated.v1', 'product.updated.v1'].sort(),
    );
  });

  it('hand the payload’s productId to productChanged', () => {
    const productChanged = vi.fn();
    const addressChanged = vi.fn();
    const handler = productPageChangeHandler(() => ({ productChanged, addressChanged }));
    handler({ productId: P1, attributeKey: 'buying_guide' });
    handler({ attributeKey: 'no_product' });
    handler(null);
    expect(productChanged.mock.calls).toEqual([[P1]]);
    expect(addressChanged).not.toHaveBeenCalled();
  });

  it('call addressChanged for a product whose URL keys changed, and for no other change', () => {
    const productChanged = vi.fn();
    const addressChanged = vi.fn();
    const handler = productPageChangeHandler(() => ({ productChanged, addressChanged }));
    handler({ productId: P1, changedFields: ['name', 'status'] });
    handler({ productId: P1, changedFields: 'urlKeys' });
    expect(addressChanged).not.toHaveBeenCalled();
    handler({ productId: P2, changedFields: ['name', 'urlKeys'] });
    expect(addressChanged.mock.calls).toEqual([[P2]]);
    expect(productChanged.mock.calls).toEqual([[P1], [P1]]);
  });
});

/**
 * Issue #3212 — a listing kept linking a renamed product's old address: Next answers the first
 * visitor after the 60 s window from the old copy, however long ago the rename was. So a changed
 * address drops the listing reads, at most once per {@link LISTINGS_DROP_INTERVAL_MS}: an import
 * that renames thousands of products goes on for minutes.
 */
describe('listing reads after a product address change', () => {
  const LISTINGS = 'catalog:products';
  const drops = (revalidate: ReturnType<typeof vi.fn>): number => tagsOf(revalidate).filter((t) => t === LISTINGS).length;

  it('drops the listing reads at once, beside the product’s own', async () => {
    const { revalidation, revalidate } = rig({ [P1]: ['new', 'old'] });
    revalidation.addressChanged(P1);
    await settle(revalidation);
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(tagsOf(revalidate)).toEqual([LISTINGS, tag(P1), tag('new'), tag('old')].sort());
  });

  it('drops them once more after the interval for a change made within it, and then no more', async () => {
    const { revalidation, revalidate } = rig();
    revalidation.addressChanged(P1);
    await settle(revalidation);
    revalidation.addressChanged(P2);
    await settle(revalidation);
    expect(drops(revalidate)).toBe(1);
    expect(tagsOf(revalidate)).toContain(tag(P2));

    await vi.advanceTimersByTimeAsync(LISTINGS_DROP_INTERVAL_MS + REVALIDATION_DEBOUNCE_MS);
    await revalidation.idle();
    expect(drops(revalidate)).toBe(2);
    expect(revalidate.mock.calls.at(-1)).toEqual([[LISTINGS]]);

    await vi.advanceTimersByTimeAsync(LISTINGS_DROP_INTERVAL_MS * 3);
    expect(drops(revalidate)).toBe(2);
  });

  it('an import renaming a product every 50 ms for five minutes drops them once per interval, and once after its end', async () => {
    const { revalidation, revalidate } = rig();
    const minutes = 5;
    const renames = (minutes * 60_000) / 50;
    for (let i = 0; i < renames; i += 1) {
      revalidation.addressChanged(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
      await vi.advanceTimersByTimeAsync(50);
    }
    const during = drops(revalidate);
    expect(during).toBeLessThanOrEqual((minutes * 60_000) / LISTINGS_DROP_INTERVAL_MS + 1);
    const calls = revalidate.mock.calls.length;
    await vi.advanceTimersByTimeAsync(LISTINGS_DROP_INTERVAL_MS + 2_000);
    expect(drops(revalidate)).toBe(during + 1);
    expect(revalidate.mock.calls.slice(calls).flatMap(([tags]) => tags)).toContain(LISTINGS);
  });

  it('past the pending cap, drops the shared tag and the listing reads once', async () => {
    const { revalidation, revalidate } = rig();
    for (let i = 0; i <= REVALIDATION_MAX_PENDING; i += 1) {
      revalidation.addressChanged(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    }
    await settle(revalidation);
    expect(tagsOf(revalidate)).toEqual(['catalog:product', LISTINGS].sort());
  });

  it('leaves them to their window after any other change', async () => {
    const { revalidation, revalidate } = rig();
    revalidation.productChanged(P1);
    await settle(revalidation);
    await vi.advanceTimersByTimeAsync(LISTINGS_DROP_INTERVAL_MS * 2);
    expect(drops(revalidate)).toBe(0);
  });

  it('a change made while a batch is in flight still drops them', async () => {
    let release: () => void = () => undefined;
    const revalidate = vi.fn((_tags: string[]) => new Promise<void>((resolve) => (release = resolve)));
    const revalidation = new ProductPageRevalidation({ revalidator: { enabled: true, revalidate }, keysOf: async () => [] });
    revalidation.productChanged(P1);
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS * 2);
    revalidation.addressChanged(P2);
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS * 2);
    expect(drops(revalidate)).toBe(0);
    release();
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS * 2);
    expect(drops(revalidate)).toBe(1);
    release();
  });

  it('a waiting drop whose time comes while a batch is in flight is still made', async () => {
    const releases: Array<() => void> = [];
    const revalidate = vi.fn((_tags: string[]) => new Promise<void>((resolve) => releases.push(resolve)));
    const revalidation = new ProductPageRevalidation({ revalidator: { enabled: true, revalidate }, keysOf: async () => [] });
    revalidation.addressChanged(P1);
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS);
    releases.shift()!();
    revalidation.addressChanged(P2);
    await vi.advanceTimersByTimeAsync(LISTINGS_DROP_INTERVAL_MS + REVALIDATION_DEBOUNCE_MS * 2);
    expect(drops(revalidate)).toBe(1);
    releases.shift()!();
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS * 2);
    expect(drops(revalidate)).toBe(2);
    releases.shift()!();
  });

  it('does nothing while the storefront revalidator is not configured', async () => {
    const revalidate = vi.fn(async (_tags: string[]) => undefined);
    const revalidation = new ProductPageRevalidation({ revalidator: { enabled: false, revalidate }, keysOf: async () => [] });
    revalidation.addressChanged(P1);
    await vi.advanceTimersByTimeAsync(LISTINGS_DROP_INTERVAL_MS * 2);
    expect(revalidate).not.toHaveBeenCalled();
  });
});

/**
 * Spec 202 (quickstart walk P10, owner ruling 2026-11-30; FR-059, FR-061) — a membership change
 * on a channel a website rule governs also drops the storefront's listing and search reads
 * (`catalog:products`), once per batch: an idle search key would otherwise show the old set to
 * its first visitor. A channel no rule governs keeps spec 163's 60 s window.
 */
describe('listing reads after a governed channel membership change', () => {
  const GOVERNED = '00000000-0000-4000-8000-0000000000c1';
  const OPEN = '00000000-0000-4000-8000-0000000000c2';
  const LISTINGS = 'catalog:products';

  function governedRig(governed: () => Promise<ReadonlySet<string>>) {
    const revalidate = vi.fn(async (_tags: string[]) => undefined);
    const governedChannelIds = vi.fn(governed);
    const warn = vi.fn();
    const revalidation = new ProductPageRevalidation({
      revalidator: { enabled: true, revalidate },
      keysOf: async () => [],
      governedChannelIds,
      log: { warn },
    });
    return { revalidation, revalidate, governedChannelIds, warn };
  }

  it('drops the listing reads once per batch when the change is on a governed channel', async () => {
    const { revalidation, revalidate, governedChannelIds } = governedRig(async () => new Set([GOVERNED]));
    revalidation.membershipChanged(P1, GOVERNED);
    revalidation.membershipChanged(P2, GOVERNED);
    revalidation.membershipChanged(P1, OPEN);
    await settle(revalidation);
    expect(governedChannelIds).toHaveBeenCalledTimes(1);
    expect(tagsOf(revalidate).filter((t) => t === LISTINGS)).toHaveLength(1);
    expect(tagsOf(revalidate)).toEqual([LISTINGS, tag(P1), tag(P2)].sort());
  });

  it('leaves the listing reads to their window when no changed channel is governed', async () => {
    const { revalidation, revalidate, governedChannelIds } = governedRig(async () => new Set([GOVERNED]));
    revalidation.membershipChanged(P1, OPEN);
    await settle(revalidation);
    expect(governedChannelIds).toHaveBeenCalledTimes(1);
    expect(tagsOf(revalidate)).toEqual([tag(P1)]);
  });

  it('asks nothing about governed channels for a write that is not a membership change', async () => {
    const { revalidation, revalidate, governedChannelIds } = governedRig(async () => new Set([GOVERNED]));
    revalidation.productChanged(P1);
    await settle(revalidation);
    expect(governedChannelIds).not.toHaveBeenCalled();
    expect(tagsOf(revalidate)).toEqual([tag(P1)]);
  });

  it('sends the listing tag once in each of two batches', async () => {
    const { revalidation, revalidate } = governedRig(async () => new Set([GOVERNED]));
    revalidation.membershipChanged(P1, GOVERNED);
    await settle(revalidation);
    revalidation.membershipChanged(P2, GOVERNED);
    await settle(revalidation);
    expect(tagsOf(revalidate).filter((t) => t === LISTINGS)).toHaveLength(2);
  });

  it('past the pending cap, drops the shared tag and the listing reads once', async () => {
    const { revalidation, revalidate } = governedRig(async () => new Set([GOVERNED]));
    for (let i = 0; i <= REVALIDATION_MAX_PENDING; i += 1) {
      revalidation.membershipChanged(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, GOVERNED);
    }
    await settle(revalidation);
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(tagsOf(revalidate)).toEqual(['catalog:product', LISTINGS].sort());
  });

  it('drops the listing reads when the governed channels cannot be read, and logs it', async () => {
    const { revalidation, revalidate, warn } = governedRig(async () => {
      throw new Error('governance down');
    });
    revalidation.membershipChanged(P1, OPEN);
    await settle(revalidation);
    expect(tagsOf(revalidate)).toEqual([LISTINGS, tag(P1)].sort());
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('with no governed-channel source wired, never drops the listing reads', async () => {
    const { revalidation, revalidate } = rig();
    revalidation.membershipChanged(P1, GOVERNED);
    await settle(revalidation);
    expect(tagsOf(revalidate)).toEqual([tag(P1)]);
  });

  describe('governedChannelIdsSource (FR-073: module off ⇒ nothing governed)', () => {
    it('answers no channel and asks nothing while product_visibility_rules is off', async () => {
      const governedChannels = vi.fn(async () => [{ salesChannelId: GOVERNED, productRuleId: P1, productRuleName: 'R' }]);
      const source = governedChannelIdsSource({ isPresent: () => false, port: () => ({ governedChannels }) });
      expect([...(await source())]).toEqual([]);
      expect(governedChannels).not.toHaveBeenCalled();
    });

    it('answers the governed channel ids while the module is on', async () => {
      const governedChannels = vi.fn(async () => [{ salesChannelId: GOVERNED, productRuleId: P1, productRuleName: 'R' }]);
      const source = governedChannelIdsSource({ isPresent: () => true, port: () => ({ governedChannels }) });
      expect([...(await source())]).toEqual([GOVERNED]);
    });

    it('with the module off, a membership change on a once-governed channel keeps the 60 s window', async () => {
      const revalidate = vi.fn(async (_tags: string[]) => undefined);
      const revalidation = new ProductPageRevalidation({
        revalidator: { enabled: true, revalidate },
        keysOf: async () => [],
        governedChannelIds: governedChannelIdsSource({
          isPresent: () => false,
          port: () => ({ governedChannels: async () => [{ salesChannelId: GOVERNED, productRuleId: P1, productRuleName: 'R' }] }),
        }),
      });
      revalidation.membershipChanged(P1, GOVERNED);
      await settle(revalidation);
      expect(tagsOf(revalidate)).toEqual([tag(P1)]);
    });
  });
});

/**
 * Spec 202 (research R-21 as amended, R-22 item 8; T112) — `search` queues its index updates, so
 * the listing drop at a governed membership commit lands before the index holds the admitted
 * products. `search.index.products_synced` names the channels whose membership changes the index
 * has caught up on; on a governed one the listing and search reads (`catalog:products`) are
 * dropped again, once per batch. The event is a hint: only its channel ids are read, a payload
 * that does not parse is logged (bounded and redacted) and counts as every channel, and the
 * retained channel set is bounded.
 */
describe('listing reads after the search index caught up (search.index.products_synced)', () => {
  const GOVERNED = '00000000-0000-4000-8000-0000000000c1';
  const OPEN = '00000000-0000-4000-8000-0000000000c2';
  const LISTINGS = 'catalog:products';
  const synced = (channelIds: unknown) => ({
    eventId: 'evt-1',
    occurredAt: '2026-12-01T10:00:00.000Z',
    channelIds,
    productCount: 500,
  });

  function syncedRig(governed: () => Promise<ReadonlySet<string>>) {
    const revalidate = vi.fn(async (_tags: string[]) => undefined);
    const keysOf = vi.fn(async () => []);
    const governedChannelIds = vi.fn(governed);
    const warn = vi.fn();
    const revalidation = new ProductPageRevalidation({
      revalidator: { enabled: true, revalidate },
      keysOf,
      governedChannelIds,
      log: { warn },
    });
    const handler = indexSyncedHandler(() => revalidation, { warn });
    return { revalidation, revalidate, keysOf, governedChannelIds, warn, handler };
  }

  it('drops the listing reads once when a named channel is governed, and reads no product key', async () => {
    const { revalidation, revalidate, keysOf, governedChannelIds } = syncedRig(async () => new Set([GOVERNED]));
    revalidation.indexSynced([OPEN, GOVERNED]);
    revalidation.indexSynced([GOVERNED]);
    await settle(revalidation);
    expect(governedChannelIds).toHaveBeenCalledTimes(1);
    expect(keysOf).not.toHaveBeenCalled();
    expect(tagsOf(revalidate)).toEqual([LISTINGS]);
  });

  it('drops nothing when only ungoverned channels are named', async () => {
    const { revalidation, revalidate, governedChannelIds } = syncedRig(async () => new Set([GOVERNED]));
    revalidation.indexSynced([OPEN]);
    await settle(revalidation);
    expect(governedChannelIds).toHaveBeenCalledTimes(1);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('joins a membership batch in flight: one listing drop beside the product tags', async () => {
    const { revalidation, revalidate } = syncedRig(async () => new Set([GOVERNED]));
    revalidation.membershipChanged(P1, GOVERNED);
    revalidation.indexSynced([GOVERNED]);
    await settle(revalidation);
    expect(tagsOf(revalidate)).toEqual([LISTINGS, tag(P1)].sort());
  });

  it('with product_visibility_rules off asks no governance port and drops nothing (FR-073)', async () => {
    const revalidate = vi.fn(async (_tags: string[]) => undefined);
    const governedChannels = vi.fn(async () => [{ salesChannelId: GOVERNED, productRuleId: P1, productRuleName: 'R' }]);
    const revalidation = new ProductPageRevalidation({
      revalidator: { enabled: true, revalidate },
      keysOf: async () => [],
      governedChannelIds: governedChannelIdsSource({ isPresent: () => false, port: () => ({ governedChannels }) }),
    });
    revalidation.indexSynced([GOVERNED]);
    await settle(revalidation);
    expect(governedChannels).not.toHaveBeenCalled();
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('drops the listing reads when the governed channels cannot be read, and logs the error', async () => {
    const failure = new Error('governance down');
    const { revalidation, revalidate, warn } = syncedRig(async () => {
      throw failure;
    });
    revalidation.indexSynced([OPEN]);
    await settle(revalidation);
    expect(tagsOf(revalidate)).toEqual([LISTINGS]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ err: failure }), expect.any(String));
  });

  it('reads nothing and asks nothing while the storefront revalidator is not configured', async () => {
    const revalidate = vi.fn();
    const governedChannelIds = vi.fn(async () => new Set([GOVERNED]));
    const revalidation = new ProductPageRevalidation({ revalidator: { enabled: false, revalidate }, keysOf: async () => [], governedChannelIds });
    revalidation.indexSynced([GOVERNED]);
    await settle(revalidation);
    expect(governedChannelIds).not.toHaveBeenCalled();
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('past the channel cap, counts as every channel: drops the listing reads once if any channel is governed', async () => {
    const { revalidation, revalidate } = syncedRig(async () => new Set([GOVERNED]));
    revalidation.indexSynced(
      Array.from({ length: REVALIDATION_MAX_CHANNELS + 1 }, (_, i) => `00000000-0000-4000-9000-${String(i).padStart(12, '0')}`),
    );
    await settle(revalidation);
    expect(tagsOf(revalidate)).toEqual([LISTINGS]);
  });

  describe('indexSyncedHandler — the event is a hint', () => {
    it('hands a valid payload’s channel ids over', async () => {
      const { revalidate, handler, revalidation, warn } = syncedRig(async () => new Set([GOVERNED]));
      handler(synced([GOVERNED]));
      await settle(revalidation);
      expect(tagsOf(revalidate)).toEqual([LISTINGS]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('logs an unparsable payload and its issues, and drops the listing reads (every channel)', async () => {
      const { revalidate, handler, revalidation, warn } = syncedRig(async () => new Set([GOVERNED]));
      const payload = synced(['not-a-uuid']);
      handler(payload);
      await settle(revalidation);
      expect(tagsOf(revalidate)).toEqual([LISTINGS]);
      expect(warn).toHaveBeenCalledTimes(1);
      const [logged] = warn.mock.calls[0]!;
      expect(logged).toEqual(expect.objectContaining({ payload, issues: expect.any(Array) }));
      expect(JSON.stringify((logged as { issues: unknown }).issues)).toContain('channelIds');
    });

    it('logs a huge unparsable payload bounded, with a truncation marker, and still drops the listing reads', async () => {
      const { revalidate, handler, revalidation, warn } = syncedRig(async () => new Set([GOVERNED]));
      handler(synced(Array.from({ length: 50_000 }, (_, i) => `not-a-uuid-${i}`)));
      await settle(revalidation);
      expect(tagsOf(revalidate)).toEqual([LISTINGS]);
      expect(warn).toHaveBeenCalledTimes(1);
      const [logged] = warn.mock.calls[0]! as [{ payload: unknown; issues: unknown }];
      expect(typeof logged.payload).toBe('string');
      expect(logged.payload as string).toContain('not-a-uuid-0');
      expect(logged.payload as string).toMatch(/…\[truncated \d+ chars\]$/);
      expect(JSON.stringify(logged).length).toBeLessThan(3 * 8_192);
    });

    it('an unparsable payload with nothing governed drops nothing', async () => {
      const { revalidate, handler, revalidation, governedChannelIds } = syncedRig(async () => new Set());
      handler({ channelIds: 'everything' });
      handler(null);
      await settle(revalidation);
      expect(governedChannelIds).toHaveBeenCalledTimes(1);
      expect(revalidate).not.toHaveBeenCalled();
    });
  });

  it('an announcement made while a batch is in flight is sent once that batch settles', async () => {
    let release: () => void = () => undefined;
    const revalidate = vi.fn(
      (_tags: string[]) =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const revalidation = new ProductPageRevalidation({
      revalidator: { enabled: true, revalidate },
      keysOf: async () => [],
      governedChannelIds: async () => new Set([GOVERNED]),
    });
    revalidation.membershipChanged(P1, GOVERNED);
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS * 10);
    expect(revalidate).toHaveBeenCalledTimes(1);
    revalidation.indexSynced([GOVERNED]);
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS * 10);
    // Still one: the catch-up waits in the pending batch behind the hung call.
    expect(revalidate).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(REVALIDATION_DEBOUNCE_MS * 10);
    expect(revalidate).toHaveBeenCalledTimes(2);
    expect(revalidate.mock.calls[1]?.[0]).toEqual([LISTINGS]);
    release();
    await revalidation.idle();
  });

  it('a membership batch joined by an unparsable announcement asks once about every channel', async () => {
    const { revalidation, revalidate, governedChannelIds, handler } = syncedRig(async () => new Set([GOVERNED]));
    revalidation.membershipChanged(P1, OPEN);
    handler({ channelIds: 'everything' });
    revalidation.membershipChanged(P2, OPEN);
    await settle(revalidation);
    expect(governedChannelIds).toHaveBeenCalledTimes(1);
    expect(tagsOf(revalidate)).toEqual([LISTINGS, tag(P1), tag(P2)].sort());
  });

  it('membership changes past the channel cap count as every channel and still drop each product', async () => {
    const { revalidation, revalidate } = syncedRig(async () => new Set([GOVERNED]));
    const products = Array.from({ length: REVALIDATION_MAX_CHANNELS + 1 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    // None of the named channels is governed; past the cap the batch no longer knows which it named.
    products.forEach((product, i) => revalidation.membershipChanged(product, `00000000-0000-4000-9000-${String(i).padStart(12, '0')}`));
    await settle(revalidation);
    const tags = tagsOf(revalidate);
    expect(tags.filter((t) => t === LISTINGS)).toHaveLength(1);
    expect(tags).toHaveLength(products.length + 1);
  });

  /** QA (spec 202, review checkpoint 5) — edge cases of the announcement. */
  describe('edge cases', () => {
    it('an empty channel list on the direct call schedules and drops nothing', async () => {
      const { revalidation, revalidate } = syncedRig(async () => new Set([GOVERNED]));
      revalidation.indexSynced([]);
      await settle(revalidation);
      expect(revalidate).not.toHaveBeenCalled();
    });

    it('an empty channelIds payload is unparsable (min 1): warned and treated as every channel', async () => {
      const { revalidation, revalidate, warn, handler } = syncedRig(async () => new Set([GOVERNED]));
      handler(synced([]));
      await settle(revalidation);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(tagsOf(revalidate)).toEqual([LISTINGS]);
    });

    it('duplicate ids do not trip the channel cap', async () => {
      const { revalidation, revalidate } = syncedRig(async () => new Set([OPEN]));
      revalidation.indexSynced(Array.from({ length: 1000 }, () => GOVERNED));
      await settle(revalidation);
      // One distinct ungoverned channel: nothing dropped (counted as every channel, it would be).
      expect(revalidate).not.toHaveBeenCalled();
    });

    it('mixed-case ids: a payload id in upper case matches the lower-case governed id', async () => {
      const { revalidation, revalidate, handler } = syncedRig(async () => new Set([GOVERNED]));
      handler(synced([GOVERNED.toUpperCase()]));
      await settle(revalidation);
      expect(tagsOf(revalidate)).toEqual([LISTINGS]);
    });

    it('mixed-case ids: a membership change on an upper-case channel id matches too', async () => {
      const { revalidation, revalidate } = syncedRig(async () => new Set([GOVERNED]));
      revalidation.membershipChanged(P1, GOVERNED.toUpperCase());
      await settle(revalidation);
      expect(tagsOf(revalidate)).toEqual([LISTINGS, tag(P1)].sort());
    });

    it('mixed-case ids: one id in two spellings counts once against the channel cap', async () => {
      const { revalidation, revalidate } = syncedRig(async () => new Set([GOVERNED]));
      const ids = Array.from({ length: 150 }, (_, i) => `00000000-0000-4000-9000-${String(i).padStart(12, 'a')}`);
      revalidation.indexSynced([...ids, ...ids.map((id) => id.toUpperCase())]);
      await settle(revalidation);
      // 150 distinct ungoverned channels: under the cap, so nothing drops.
      expect(revalidate).not.toHaveBeenCalled();
    });

    it('product_visibility_rules switched off between announcement and flush: nothing dropped, port not asked', async () => {
      let on = true;
      const governedChannels = vi.fn(async () => [{ salesChannelId: GOVERNED, productRuleId: P1, productRuleName: 'R' }]);
      const revalidate = vi.fn(async (_tags: string[]) => undefined);
      const revalidation = new ProductPageRevalidation({
        revalidator: { enabled: true, revalidate },
        keysOf: async () => [],
        governedChannelIds: governedChannelIdsSource({ isPresent: () => on, port: () => ({ governedChannels }) }),
      });
      revalidation.indexSynced([GOVERNED]);
      on = false;
      await settle(revalidation);
      expect(governedChannels).not.toHaveBeenCalled();
      expect(revalidate).not.toHaveBeenCalled();
    });

    it('debounce: announcements 100 ms apart are one call; none is sent before the quiet period', async () => {
      const { revalidation, revalidate } = syncedRig(async () => new Set([GOVERNED]));
      revalidation.indexSynced([GOVERNED]);
      await vi.advanceTimersByTimeAsync(100);
      revalidation.indexSynced([GOVERNED]);
      await vi.advanceTimersByTimeAsync(100);
      expect(revalidate).not.toHaveBeenCalled();
      await settle(revalidation);
      expect(revalidate).toHaveBeenCalledTimes(1);
    });

    it('a 5xx from the storefront on an index catch-up is logged and never thrown', async () => {
      const warn = vi.fn();
      const fetchFn = vi.fn(async () => new Response(null, { status: 503 }));
      const revalidation = new ProductPageRevalidation({
        revalidator: new StorefrontRevalidator({
          baseUrl: 'http://storefront.test',
          secret: 'x',
          fetchFn: fetchFn as unknown as typeof fetch,
          logger: { warn },
        }),
        keysOf: async () => [],
        governedChannelIds: async () => new Set([GOVERNED]),
      });
      revalidation.indexSynced([GOVERNED]);
      await settle(revalidation);
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ status: 503 }), expect.any(String));
    });

    it('with the storefront settings missing (revalidator disabled): no governance read, no call', async () => {
      const governedChannelIds = vi.fn(async () => new Set([GOVERNED]));
      const revalidation = new ProductPageRevalidation({
        revalidator: new StorefrontRevalidator({ baseUrl: undefined, secret: undefined }),
        keysOf: async () => [],
        governedChannelIds,
      });
      const warn = vi.fn();
      const handler = indexSyncedHandler(() => revalidation, { warn });
      handler(synced([GOVERNED]));
      handler(synced([GOVERNED]));
      handler({ channelIds: 'unparsable' });
      await settle(revalidation);
      expect(governedChannelIds).not.toHaveBeenCalled();
      // One warn for the process, not one per announcement: the worker is missing its settings.
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ storefrontRevalidationConfigured: false }),
        expect.stringContaining('search.index.products_synced received but storefront revalidation is not configured in this process'),
      );
    });
  });
});
