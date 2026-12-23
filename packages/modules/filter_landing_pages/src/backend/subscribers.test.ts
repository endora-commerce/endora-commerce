import { describe, expect, it, vi } from 'vitest';
import { FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS, filterLandingPagesChangedEventSchema, type FilterLandingPagesChangedEvent } from '@endora-commerce/contracts';
import {
  FILTER_LANDING_PAGES_CATEGORY_EVENTS,
  LANDING_CHANGED_EVENT_MAX_IDS,
  affectedCategoryIds,
  CategoryChangeBatch,
  createChannelCategoriesHandler,
  createLandingChangedHandler,
  type LandingCategoryEventName,
  type LandingCategoryNode,
  type LandingPageRef,
} from './subscribers.js';

/**
 * `specs/218-filter-landing-pages/` T024 — the module's subscribers (`contracts/sources-and-events.md`
 * §1; research R-7, R-9; FR-022, review S2): the three category events re-announced as
 * `filter_landing_pages.changed.v1` with `cause: 'category'` for the landing pages they affect —
 * the subtree for `category.updated.v1`, the category's own pages for `category.url_keys.updated.v1`,
 * its own pages for `category.deleted.v1` —
 * nothing when none is affected, at most 1 000 ids per event; and the module's own event dropping
 * every process's index and the storefront's tagged copies. The `cause: 'write'` event of every
 * Command is `commands/filter-landing-page.commands.test.ts`'s; the real catalogue, the bus and
 * Redis are `backend/test/integration/filter_landing_pages/subscribers.test.ts`'s.
 */

const id = (n: number) => `21800000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CHANNEL_A = id(9001);
const CHANNEL_B = id(9002);

// root ─ parent ─ child ─ grandchild;  root ─ sibling;  orphan's parent is gone;  dormant ─ sleeper
const ROOT = id(1);
const PARENT = id(2);
const CHILD = id(3);
const GRANDCHILD = id(4);
const SIBLING = id(5);
const ORPHAN = id(6);
const DORMANT = id(7);
const SLEEPER = id(8);
const GONE = id(99);

function node(nodeId: string, parentCategoryId: string | null, deletedAt: Date | null = null): LandingCategoryNode {
  return { id: nodeId, parentCategoryId, deletedAt };
}

const TREE: LandingCategoryNode[] = [
  node(ROOT, null),
  node(PARENT, ROOT),
  node(CHILD, PARENT),
  node(GRANDCHILD, CHILD),
  node(SIBLING, ROOT),
  node(ORPHAN, GONE),
  node(DORMANT, null),
  node(SLEEPER, DORMANT),
];

describe('affectedCategoryIds', () => {
  const affected = (changes: { own?: string[]; subtrees?: string[] }, tree = TREE) =>
    affectedCategoryIds({ own: new Set(changes.own ?? []), subtrees: new Set(changes.subtrees ?? []) }, tree).sort();

  it('a subtree change: the category and every descendant, by parent links', () => {
    expect(affected({ subtrees: [PARENT] })).toEqual([PARENT, CHILD, GRANDCHILD].sort());
    expect(affected({ subtrees: [GRANDCHILD] })).toEqual([GRANDCHILD]);
    expect(affected({ subtrees: [ROOT] })).toEqual([ROOT, PARENT, CHILD, GRANDCHILD, SIBLING].sort());
  });

  it('a subtree change of a category the read does not show: that category, and its children by parent links', () => {
    expect(affected({ subtrees: [id(98)] })).toEqual([id(98)]);
    expect(affected({ subtrees: [GONE] })).toEqual([GONE, ORPHAN].sort());
  });

  it('a deleted category carries no subtree on', () => {
    expect(affected({ subtrees: [ROOT] }, [node(ROOT, null), node(PARENT, ROOT, new Date()), node(CHILD, PARENT)])).toEqual([ROOT]);
  });

  it('an own change: the category only', () => {
    expect(affected({ own: [PARENT] })).toEqual([PARENT]);
  });

  it('several changes: their union, each category once, and no descendant of an own change', () => {
    expect(affected({ own: [CHILD, DORMANT], subtrees: [CHILD, SIBLING] })).toEqual([CHILD, GRANDCHILD, SIBLING, DORMANT].sort());
  });

  it('survives a corrupt parent cycle', () => {
    expect(affected({ subtrees: [ROOT] }, [node(ROOT, PARENT), node(PARENT, ROOT)])).toEqual([ROOT, PARENT].sort());
  });
});

function pagesOn(categoryIds: readonly string[], all: readonly LandingPageRef[]): LandingPageRef[] {
  return all.filter((page) => categoryIds.includes(page.categoryId));
}

function harness(pages: LandingPageRef[], tree: LandingCategoryNode[] = TREE) {
  const emitted: FilterLandingPagesChangedEvent[] = [];
  const listCategories = vi.fn(async () => tree);
  const hasLandingPages = vi.fn(async () => pages.length > 0);
  const landingPagesOf = vi.fn(async (categoryIds: readonly string[]) => pagesOn(categoryIds, pages));
  const deps = { listCategories, hasLandingPages, landingPagesOf, emit: (event: FilterLandingPagesChangedEvent) => void emitted.push(event) };
  const batch = new CategoryChangeBatch();
  const announce = async (...changes: Array<[LandingCategoryEventName, unknown]>) => {
    for (const [eventName, payload] of changes) batch.collect(eventName, payload);
    await batch.announce(deps);
  };
  return { emitted, listCategories, hasLandingPages, landingPagesOf, deps, batch, announce };
}

describe('the category subscribers re-announce the landing pages they affect', () => {
  const pages: LandingPageRef[] = [
    { id: id(101), salesChannelId: CHANNEL_A, categoryId: PARENT },
    { id: id(102), salesChannelId: CHANNEL_B, categoryId: CHILD },
    { id: id(103), salesChannelId: CHANNEL_A, categoryId: GRANDCHILD },
    { id: id(104), salesChannelId: CHANNEL_A, categoryId: SIBLING },
  ];

  it('the three events, and only those, are subscribed', () => {
    expect([...FILTER_LANDING_PAGES_CATEGORY_EVENTS]).toEqual(['category.updated.v1', 'category.url_keys.updated.v1', 'category.deleted.v1']);
  });

  it('category.updated.v1 on a parent: the parent\'s pages and every descendant\'s, cause category', async () => {
    const h = harness(pages);
    await h.announce(['category.updated.v1', { categoryId: PARENT, eventId: 'x', occurredAt: new Date().toISOString() }]);
    expect(h.emitted).toHaveLength(1);
    const event = filterLandingPagesChangedEventSchema.parse(h.emitted[0]);
    expect(event.cause).toBe('category');
    expect(event.landingPageIds.sort()).toEqual([id(101), id(102), id(103)].sort());
    expect(event.salesChannelIds.sort()).toEqual([CHANNEL_A, CHANNEL_B].sort());
    expect(event.categoryIds.sort()).toEqual([PARENT, CHILD, GRANDCHILD].sort());
    expect(h.listCategories).toHaveBeenCalledTimes(1);
  });

  it('category.url_keys.updated.v1: the category\'s own pages, with no tree read', async () => {
    const h = harness(pages);
    await h.announce(['category.url_keys.updated.v1', { categoryId: PARENT }]);
    expect(h.emitted.map((event) => event.landingPageIds)).toEqual([[id(101)]]);
    expect(h.listCategories).not.toHaveBeenCalled();
  });

  it('category.deleted.v1: its own pages, not those under some other missing or inactive ancestor, with no tree read', async () => {
    const h = harness([...pages, { id: id(105), salesChannelId: CHANNEL_B, categoryId: SLEEPER }, { id: id(106), salesChannelId: CHANNEL_B, categoryId: ORPHAN }]);
    await h.announce(['category.deleted.v1', { categoryId: GRANDCHILD }]);
    expect(h.emitted.map((event) => event.landingPageIds)).toEqual([[id(103)]]);
    expect(h.listCategories).not.toHaveBeenCalled();
  });

  it('nothing is announced when no landing page is affected', async () => {
    const h = harness(pages);
    await h.announce(['category.updated.v1', { categoryId: DORMANT }], ['category.url_keys.updated.v1', { categoryId: ROOT }]);
    expect(h.emitted).toEqual([]);
  });

  it('reads nothing but the existence check while there is no landing page', async () => {
    const h = harness([]);
    await h.announce(['category.updated.v1', { categoryId: PARENT }]);
    expect(h.emitted).toEqual([]);
    expect(h.listCategories).not.toHaveBeenCalled();
    expect(h.landingPagesOf).not.toHaveBeenCalled();
  });

  it('a payload without a category id announces nothing and reads nothing', async () => {
    const h = harness(pages);
    expect(h.batch.collect('category.updated.v1', { nope: true })).toBe(false);
    expect(h.batch.collect('category.updated.v1', null)).toBe(false);
    await h.batch.announce(h.deps);
    expect(h.emitted).toEqual([]);
    expect(h.hasLandingPages).not.toHaveBeenCalled();
  });

  it('more than 1 000 ids are split into several events, each naming its own channels and categories', async () => {
    const many: LandingPageRef[] = Array.from({ length: 2_345 }, (_, i) => ({
      id: id(10_000 + i),
      salesChannelId: i < 1_500 ? CHANNEL_A : CHANNEL_B,
      categoryId: i % 2 === 0 ? PARENT : CHILD,
    }));
    const h = harness(many);
    await h.announce(['category.updated.v1', { categoryId: PARENT }]);
    expect(LANDING_CHANGED_EVENT_MAX_IDS).toBe(1_000);
    expect(h.emitted.map((event) => event.landingPageIds.length)).toEqual([1_000, 1_000, 345]);
    expect(new Set(h.emitted.flatMap((event) => event.landingPageIds)).size).toBe(2_345);
    expect(h.emitted[0]!.salesChannelIds).toEqual([CHANNEL_A]);
    expect(h.emitted[2]!.salesChannelIds).toEqual([CHANNEL_B]);
    for (const event of h.emitted) {
      filterLandingPagesChangedEventSchema.parse(event);
    }
    expect(new Set(h.emitted.map((event) => event.eventId)).size).toBe(3);
  });
});

describe('category events are collected: one tree read and one announcement for a batch', () => {
  const pages: LandingPageRef[] = [
    { id: id(101), salesChannelId: CHANNEL_A, categoryId: PARENT },
    { id: id(103), salesChannelId: CHANNEL_A, categoryId: GRANDCHILD },
    { id: id(104), salesChannelId: CHANNEL_B, categoryId: SIBLING },
    { id: id(105), salesChannelId: CHANNEL_B, categoryId: SLEEPER },
  ];

  it('a batch of the three events reads the tree and the pages once and names the union once', async () => {
    const h = harness(pages);
    await h.announce(
      ['category.updated.v1', { categoryId: PARENT }],
      ['category.updated.v1', { categoryId: CHILD }],
      ['category.url_keys.updated.v1', { categoryId: PARENT }],
      ['category.url_keys.updated.v1', { categoryId: DORMANT }],
      ['category.deleted.v1', { categoryId: SIBLING }],
    );
    expect(h.listCategories).toHaveBeenCalledTimes(1);
    expect(h.landingPagesOf).toHaveBeenCalledTimes(1);
    // DORMANT's keys changed, not its activation: SLEEPER below it is not affected.
    expect(h.emitted.map((event) => event.landingPageIds)).toEqual([[id(101), id(103), id(104)]]);
  });

  it('announcements asked for in one tick make one pass, and each resolves once its own changes are announced', async () => {
    const h = harness(pages);
    const announced = [PARENT, SIBLING, SLEEPER].map((categoryId) => {
      h.batch.collect('category.updated.v1', { categoryId });
      return h.batch.announce(h.deps);
    });
    await Promise.all(announced);
    expect(h.listCategories).toHaveBeenCalledTimes(1);
    expect(h.emitted).toHaveLength(1);
    expect(h.emitted[0]!.landingPageIds).toEqual([id(101), id(103), id(104), id(105)]);
  });

  it('a change collected while a pass reads goes to the next pass, never lost', async () => {
    const h = harness(pages);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    h.landingPagesOf.mockImplementationOnce(async (categoryIds) => {
      await gate;
      return pagesOn(categoryIds, pages);
    });
    h.batch.collect('category.deleted.v1', { categoryId: PARENT });
    const first = h.batch.announce(h.deps);
    await vi.waitFor(() => expect(h.landingPagesOf).toHaveBeenCalledTimes(1));
    h.batch.collect('category.deleted.v1', { categoryId: SIBLING });
    const second = h.batch.announce(h.deps);
    release();
    await Promise.all([first, second]);
    expect(h.emitted.map((event) => event.landingPageIds)).toEqual([[id(101)], [id(104)]]);
  });

  it('a failed pass is reported to its caller and does not stop the next one', async () => {
    const h = harness(pages);
    h.landingPagesOf.mockRejectedValueOnce(new Error('database down'));
    await expect(h.announce(['category.deleted.v1', { categoryId: PARENT }])).rejects.toThrow('database down');
    await h.announce(['category.deleted.v1', { categoryId: SIBLING }]);
    // What the failed pass took is announced with the next one.
    expect(h.emitted.map((event) => event.landingPageIds)).toEqual([[id(101), id(104)]]);
  });
});

describe('the module\'s own change event: every index dropped, the storefront revalidated', () => {
  const event = (overrides: Partial<FilterLandingPagesChangedEvent> = {}): FilterLandingPagesChangedEvent => ({
    eventId: id(7777),
    occurredAt: new Date().toISOString(),
    landingPageIds: [id(101)],
    salesChannelIds: [CHANNEL_A],
    categoryIds: [PARENT, CHILD],
    cause: 'write',
    ...overrides,
  });

  it.each(['write', 'category'] as const)('cause %s: drops the channels\' indexes everywhere and revalidates all + category(id)', async (cause) => {
    const publishDrop = vi.fn(async () => undefined);
    const revalidate = vi.fn(async () => undefined);
    await createLandingChangedHandler({ index: { publishDrop }, revalidate })(event({ cause }));
    expect(publishDrop).toHaveBeenCalledWith([CHANNEL_A], [PARENT, CHILD]);
    expect(revalidate).toHaveBeenCalledWith([
      FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.all,
      FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.category(PARENT),
      FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.category(CHILD),
    ]);
  });

  it('a payload it cannot read drops every index and revalidates every landing read', async () => {
    const publishDrop = vi.fn(async () => undefined);
    const revalidate = vi.fn(async () => undefined);
    await createLandingChangedHandler({ index: { publishDrop }, revalidate })({ landingPageIds: 'nope' });
    expect(publishDrop).toHaveBeenCalledWith(null);
    expect(revalidate).toHaveBeenCalledWith([FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.all]);
  });
});

describe('createChannelCategoriesHandler — which categories a channel shows may have changed (issue #2680)', () => {
  function setup() {
    const publishDrop = vi.fn(async () => undefined);
    const revalidate = vi.fn(async () => undefined);
    const reportSitemap = vi.fn();
    return { publishDrop, revalidate, reportSitemap, handle: createChannelCategoriesHandler({ index: { publishDrop }, revalidate, reportSitemap }) };
  }

  it('a category assigned to a channel or removed: every landing page of that channel, no emptiness record', async () => {
    const h = setup();
    await h.handle('sales_channels.membership_changed', { entityType: 'category', entityId: CHILD, channelId: CHANNEL_A, action: 'added' });
    expect(h.publishDrop).toHaveBeenCalledWith([CHANNEL_A], []);
    expect(h.revalidate).toHaveBeenCalledWith([FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.all]);
    expect(h.reportSitemap).toHaveBeenCalledWith({ salesChannelIds: [CHANNEL_A], entityIds: null });
  });

  it('a deleted category may have been the last one assigned anywhere: every channel', async () => {
    const h = setup();
    await h.handle('category.deleted.v1', { categoryId: CHILD });
    expect(h.publishDrop).toHaveBeenCalledWith(null, []);
    expect(h.reportSitemap).toHaveBeenCalledWith({ salesChannelIds: null, entityIds: null });
  });

  it('a product entering or leaving a channel changes nothing here', async () => {
    const h = setup();
    await h.handle('sales_channels.membership_changed', { entityType: 'product', entityId: CHILD, channelId: CHANNEL_A, action: 'added' });
    expect(h.publishDrop).not.toHaveBeenCalled();
    expect(h.revalidate).not.toHaveBeenCalled();
    expect(h.reportSitemap).not.toHaveBeenCalled();
  });

  it('a bulk assignment asks the storefront once more at most while a call is in flight, and never misses the last change', async () => {
    const h = setup();
    let release!: () => void;
    h.revalidate.mockImplementationOnce(() => new Promise<undefined>((resolve) => (release = () => resolve(undefined))));
    const change = (n: number) => h.handle('sales_channels.membership_changed', { entityType: 'category', entityId: id(5000 + n), channelId: CHANNEL_A, action: 'added' });
    const first = change(0);
    await vi.waitFor(() => expect(h.revalidate).toHaveBeenCalledTimes(1));
    const burst = Array.from({ length: 200 }, (_, n) => change(n + 1));
    // The indexes do not wait for the storefront.
    await vi.waitFor(() => expect(h.publishDrop).toHaveBeenCalledTimes(201));
    expect(h.revalidate).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, ...burst]);
    expect(h.revalidate).toHaveBeenCalledTimes(2);
  });
});
