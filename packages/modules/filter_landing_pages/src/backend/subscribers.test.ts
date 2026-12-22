import { describe, expect, it, vi } from 'vitest';
import { FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS, filterLandingPagesChangedEventSchema, type FilterLandingPagesChangedEvent } from '@endora-commerce/contracts';
import {
  FILTER_LANDING_PAGES_CATEGORY_EVENTS,
  LANDING_CHANGED_EVENT_MAX_IDS,
  affectedCategoryIds,
  createCategoryChangeHandler,
  createLandingChangedHandler,
  type LandingCategoryNode,
  type LandingPageRef,
} from './subscribers.js';

/**
 * `specs/218-filter-landing-pages/` T024 — the module's subscribers (`contracts/sources-and-events.md`
 * §1; research R-7, R-9; FR-022, review S2): the three category events re-announced as
 * `filter_landing_pages.changed.v1` with `cause: 'category'` for the landing pages they affect —
 * the subtree for `category.updated.v1`, the category's own pages for `category.url_keys.updated.v1`,
 * its own pages and those left under a missing or inactive ancestor for `category.deleted.v1` —
 * nothing when none is affected, at most 1 000 ids per event; and the module's own event dropping
 * every process's index and the storefront's tagged copies. The `cause: 'write'` event of every
 * Command is `commands/filter-landing-page.commands.test.ts`'s; the real catalogue, the bus and
 * Redis are `backend/test/integration/filter_landing_pages/subscribers.test.ts`'s.
 */

const id = (n: number) => `21800000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CHANNEL_A = id(9001);
const CHANNEL_B = id(9002);

// root ─ parent ─ child ─ grandchild;  root ─ sibling;  orphan's parent is gone;  dormant (inactive) ─ sleeper
const ROOT = id(1);
const PARENT = id(2);
const CHILD = id(3);
const GRANDCHILD = id(4);
const SIBLING = id(5);
const ORPHAN = id(6);
const DORMANT = id(7);
const SLEEPER = id(8);
const GONE = id(99);

function node(nodeId: string, parentCategoryId: string | null, isActive = true, deletedAt: Date | null = null): LandingCategoryNode {
  return { id: nodeId, parentCategoryId, isActive, deletedAt };
}

const TREE: LandingCategoryNode[] = [
  node(ROOT, null),
  node(PARENT, ROOT),
  node(CHILD, PARENT),
  node(GRANDCHILD, CHILD),
  node(SIBLING, ROOT),
  node(ORPHAN, GONE),
  node(DORMANT, null, false),
  node(SLEEPER, DORMANT),
];

describe('affectedCategoryIds', () => {
  it('category.updated.v1: the category and every descendant, by parent links', () => {
    expect(affectedCategoryIds('category.updated.v1', PARENT, TREE).sort()).toEqual([PARENT, CHILD, GRANDCHILD].sort());
    expect(affectedCategoryIds('category.updated.v1', GRANDCHILD, TREE)).toEqual([GRANDCHILD]);
    expect(affectedCategoryIds('category.updated.v1', ROOT, TREE).sort()).toEqual([ROOT, PARENT, CHILD, GRANDCHILD, SIBLING].sort());
  });

  it('category.updated.v1 for a category the read does not show: that category only', () => {
    expect(affectedCategoryIds('category.updated.v1', id(98), TREE)).toEqual([id(98)]);
    // Its children by parent links still follow it.
    expect(affectedCategoryIds('category.updated.v1', GONE, TREE).sort()).toEqual([GONE, ORPHAN].sort());
  });

  it('category.url_keys.updated.v1: the category only — a key change moves no descendant', () => {
    expect(affectedCategoryIds('category.url_keys.updated.v1', PARENT, TREE)).toEqual([PARENT]);
  });

  it('category.deleted.v1: the category, and every category with an ancestor missing or inactive', () => {
    const tree = TREE.map((entry) => (entry.id === CHILD ? { ...entry, deletedAt: new Date() } : entry));
    expect(affectedCategoryIds('category.deleted.v1', CHILD, tree).sort()).toEqual([CHILD, GRANDCHILD, ORPHAN, SLEEPER].sort());
  });

  it('survives a corrupt parent cycle', () => {
    const tree = [node(ROOT, PARENT), node(PARENT, ROOT)];
    expect(affectedCategoryIds('category.updated.v1', ROOT, tree).sort()).toEqual([ROOT, PARENT].sort());
    expect(affectedCategoryIds('category.deleted.v1', GONE, tree)).toEqual([GONE]);
  });
});

function pagesOn(categoryIds: readonly string[], all: readonly LandingPageRef[]): LandingPageRef[] {
  return all.filter((page) => categoryIds.includes(page.categoryId));
}

function harness(pages: LandingPageRef[], tree: LandingCategoryNode[] = TREE) {
  const emitted: FilterLandingPagesChangedEvent[] = [];
  const listCategories = vi.fn(async () => tree);
  const landingPagesOf = vi.fn(async (categoryIds: readonly string[]) => pagesOn(categoryIds, pages));
  const deps = { listCategories, hasLandingPages: async () => pages.length > 0, landingPagesOf, emit: (event: FilterLandingPagesChangedEvent) => void emitted.push(event) };
  return { emitted, listCategories, landingPagesOf, deps };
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
    await createCategoryChangeHandler('category.updated.v1', h.deps)({ categoryId: PARENT, eventId: 'x', occurredAt: new Date().toISOString() });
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
    await createCategoryChangeHandler('category.url_keys.updated.v1', h.deps)({ categoryId: PARENT });
    expect(h.emitted.map((event) => event.landingPageIds)).toEqual([[id(101)]]);
    expect(h.listCategories).not.toHaveBeenCalled();
  });

  it('category.deleted.v1: its own pages and those under a missing or inactive ancestor', async () => {
    const tree = TREE.map((entry) => (entry.id === PARENT ? { ...entry, deletedAt: new Date() } : entry));
    const h = harness([...pages, { id: id(105), salesChannelId: CHANNEL_B, categoryId: SLEEPER }], tree);
    await createCategoryChangeHandler('category.deleted.v1', h.deps)({ categoryId: PARENT });
    expect(h.emitted).toHaveLength(1);
    expect(h.emitted[0]!.landingPageIds.sort()).toEqual([id(101), id(102), id(103), id(105)].sort());
  });

  it('nothing is announced when no landing page is affected', async () => {
    const h = harness(pages);
    await createCategoryChangeHandler('category.updated.v1', h.deps)({ categoryId: DORMANT });
    await createCategoryChangeHandler('category.url_keys.updated.v1', h.deps)({ categoryId: ROOT });
    expect(h.emitted).toEqual([]);
  });

  it('reads no category tree while there is no landing page', async () => {
    const h = harness([]);
    await createCategoryChangeHandler('category.updated.v1', h.deps)({ categoryId: PARENT });
    await createCategoryChangeHandler('category.deleted.v1', h.deps)({ categoryId: PARENT });
    expect(h.emitted).toEqual([]);
    expect(h.listCategories).not.toHaveBeenCalled();
  });

  it('a payload without a category id announces nothing and reads nothing', async () => {
    const h = harness(pages);
    await createCategoryChangeHandler('category.updated.v1', h.deps)({ nope: true });
    expect(h.emitted).toEqual([]);
    expect(h.landingPagesOf).not.toHaveBeenCalled();
  });

  it('more than 1 000 ids are split into several events, each naming its own channels and categories', async () => {
    const many: LandingPageRef[] = Array.from({ length: 2_345 }, (_, i) => ({
      id: id(10_000 + i),
      salesChannelId: i < 1_500 ? CHANNEL_A : CHANNEL_B,
      categoryId: i % 2 === 0 ? PARENT : CHILD,
    }));
    const h = harness(many);
    await createCategoryChangeHandler('category.updated.v1', h.deps)({ categoryId: PARENT });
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
    expect(publishDrop).toHaveBeenCalledWith([CHANNEL_A]);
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
