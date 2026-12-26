import { describe, expect, it } from 'vitest';
import { CMS_CONTENT_CHANGED_EVENT, SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS, type SeoEntityType, type SeoPageDirectivesChangedEvent } from '@endora-commerce/contracts';
import { CategoryTargetChanges, DIRECTIVE_TARGET_CHANGE_EVENTS, directiveTargetChangedHandler, type DirectiveTargetChangeDeps } from './directive-target-changes.js';

/**
 * `specs/220-page-robots-canonical/` PR-1p (review of PR-1, point 4) — a canonical target's owner
 * reports that the target changed (its address, its availability, its deletion): the storefront's
 * cached directives of every page naming it **by identity** are dropped at once, rather than kept for
 * up to the 300 s cache window. Pages naming it by a path are not found here; their answer follows
 * within that window (ruling OQ-1).
 */

const P1 = '00000000-0000-4000-8000-000000000001';
const P2 = '00000000-0000-4000-8000-000000000002';
const NAMER = '00000000-0000-4000-8000-0000000000aa';
const envelope = { eventId: 'e-1', occurredAt: '2026-12-22T00:00:00.000Z' };

function harness(names: Array<{ entityType: SeoEntityType; entityId: string }> = [{ entityType: 'product', entityId: NAMER }]) {
  const announced: SeoPageDirectivesChangedEvent[] = [];
  const asked: Array<{ entityType: SeoEntityType; ids: readonly string[] | '*' }> = [];
  const revalidated: string[][] = [];
  const deps: DirectiveTargetChangeDeps = {
    namers: async (entityType, ids) => {
      asked.push({ entityType, ids });
      return names;
    },
    announce: (event) => void announced.push(event),
    revalidator: () => ({ revalidate: async (tags) => void revalidated.push(tags) }),
  };
  const handle = (event: string) => directiveTargetChangedHandler(event, deps);
  return { asked, announced, revalidated, handle, deps };
}

describe('directive target changes (220 PR-1p)', () => {
  it('listens to the owners\' address, availability and deletion events', () => {
    expect(DIRECTIVE_TARGET_CHANGE_EVENTS).toEqual({
      'product.updated.v1': 'product',
      'product.archived.v1': 'product',
      'product.deleted.v1': 'product',
      'category.updated.v1': 'category',
      'category.url_keys.updated.v1': 'category',
      'category.deleted.v1': 'category',
      [CMS_CONTENT_CHANGED_EVENT]: 'cms_page',
    });
  });

  it('a product change drops the cached directives of the pages naming it', async () => {
    const h = harness();
    await h.handle('product.updated.v1')({ ...envelope, productId: P1, changedFields: ['urlKeys'] });
    expect(h.asked).toEqual([{ entityType: 'product', ids: [P1] }]);
    expect(h.revalidated).toEqual([[SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity('product', NAMER)]]);
  });

  it("a product's own directive change is announced for it and every page naming it (directives-api.md §5)", async () => {
    const h = harness();
    await h.handle('product.updated.v1')({ ...envelope, productId: P1, changedFields: ['seo', 'seo:canonical', 'urlKeys'] });
    expect(h.announced).toHaveLength(1);
    expect(h.announced[0]).toMatchObject({
      targets: [
        { entityType: 'product', entityId: P1 },
        { entityType: 'product', entityId: NAMER },
      ],
      salesChannelIds: null,
    });
    // The announcement's own subscriber drops the cache; it is not dropped twice.
    expect(h.revalidated).toEqual([]);
  });

  it("a product's own directive change is announced when no page names it", async () => {
    const h = harness([]);
    await h.handle('product.updated.v1')({ ...envelope, productId: P1, changedFields: ['seo', 'seo:robots'] });
    expect(h.announced[0]?.targets).toEqual([{ entityType: 'product', entityId: P1 }]);
  });

  it('a change of its other SEO fields announces no directive change', async () => {
    const h = harness();
    await h.handle('product.updated.v1')({ ...envelope, productId: P1, changedFields: ['seo', 'seo:title'] });
    expect(h.announced).toEqual([]);
  });

  it('a category key change and a category deletion name the category', async () => {
    const h = harness();
    await h.handle('category.url_keys.updated.v1')({ ...envelope, categoryId: P1 });
    await h.handle('category.deleted.v1')({ ...envelope, categoryId: P2 });
    expect(h.asked).toEqual([
      { entityType: 'category', ids: [P1] },
      { entityType: 'category', ids: [P2] },
    ]);
  });

  it('a CMS page change names its pages, every page without them, and none for a block, template, hook or assets change', async () => {
    const h = harness();
    await h.handle(CMS_CONTENT_CHANGED_EVENT)({ ...envelope, kind: 'page', slugs: ['a'], pageIds: [P1, P2] });
    await h.handle(CMS_CONTENT_CHANGED_EVENT)({ ...envelope, kind: 'page', slugs: ['a'] });
    await h.handle(CMS_CONTENT_CHANGED_EVENT)({ ...envelope, kind: 'block', codes: ['footer'] });
    expect(h.asked).toEqual([
      { entityType: 'cms_page', ids: [P1, P2] },
      { entityType: 'cms_page', ids: '*' },
    ]);
  });

  it('nothing is revalidated when no page names the target', async () => {
    const revalidated: string[][] = [];
    await directiveTargetChangedHandler('product.deleted.v1', {
      namers: async () => [],
      announce: () => undefined,
      revalidator: () => ({ revalidate: async (tags) => void revalidated.push(tags) }),
    })({ ...envelope, productId: P1 });
    expect(revalidated).toEqual([]);
  });

  it('a payload it cannot read asks for every page naming that type', async () => {
    const h = harness();
    await h.handle('product.updated.v1')({ ...envelope });
    expect(h.asked).toEqual([{ entityType: 'product', ids: '*' }]);
  });

  // Issue #3312 — a categories import announces one event per category it changed.
  it('the category changes of a commit are looked up once, and then not again', async () => {
    const h = harness();
    const changes = new CategoryTargetChanges();
    for (const categoryId of [P1, P2, P1]) changes.collect({ ...envelope, categoryId });
    await changes.drop(h.deps);
    await changes.drop(h.deps);
    expect(h.asked).toEqual([{ entityType: 'category', ids: [P1, P2] }]);
    expect(h.revalidated).toEqual([[SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity('product', NAMER)]]);
  });

  it('of two commits at once, the second answers only when its cache drops are asked for', async () => {
    const h = harness();
    const changes = new CategoryTargetChanges();
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const deps = { ...h.deps, namers: async (type: SeoEntityType, ids: readonly string[] | '*') => (await held, h.deps.namers(type, ids)) };
    // Both commits' events are collected before the first signal is handled, so its pass takes both.
    changes.collect({ ...envelope, categoryId: P1 });
    changes.collect({ ...envelope, categoryId: P2 });
    let answered = 0;
    const both = [changes.drop(deps), changes.drop(deps)].map((pass) => pass.then(() => (answered += 1)));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(answered).toBe(0);
    release();
    await Promise.all(both);
    expect(h.asked).toEqual([{ entityType: 'category', ids: [P1, P2] }]);
    expect(h.revalidated).toHaveLength(1);
  });

  it('a lookup that fails loses no change: the next pass takes them with its own', async () => {
    const h = harness();
    const changes = new CategoryTargetChanges();
    changes.collect({ ...envelope, categoryId: P1 });
    await expect(changes.drop({ ...h.deps, namers: async () => Promise.reject(new Error('no database')) })).rejects.toThrow('no database');
    changes.collect({ ...envelope, categoryId: P2 });
    await changes.drop(h.deps);
    expect(h.asked).toEqual([{ entityType: 'category', ids: [P1, P2] }]);
  });

  it('a payload that names no category, or more than 1 000 of them, asks for every page naming one', async () => {
    const h = harness();
    const changes = new CategoryTargetChanges();
    changes.collect({ ...envelope, categoryId: P1 });
    changes.collect({ ...envelope });
    await changes.drop(h.deps);
    for (let i = 0; i <= 1_000; i += 1) changes.collect({ ...envelope, categoryId: `id-${i}` });
    await changes.drop(h.deps);
    expect(h.asked.map(({ ids }) => ids)).toEqual(['*', '*']);
  });
});
