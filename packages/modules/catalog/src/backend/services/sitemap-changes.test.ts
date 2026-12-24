import { describe, expect, it, vi } from 'vitest';
import { createCatalogSitemapChanges } from './sitemap-changes.js';
import { createCategoriesSitemapSource, createProductsSitemapSource } from './sitemap-sources.js';

/** `specs/217-sitemap-index/` T033a. That `index.ts` subscribes them is held by `sitemap-freshness` on a booted server. */
describe('createCatalogSitemapChanges', () => {
  const setup = () => {
    const products = { notify: vi.fn() };
    const categories = { notify: vi.fn() };
    return { products: products.notify, categories: categories.notify, changes: createCatalogSitemapChanges(() => ({ products, categories })) };
  };
  const EVERYTHING = { salesChannelIds: null, entityIds: null };

  it.each([undefined, ['media'], ['name'], ['publicationWindow']])('reports the product on every channel, whatever changed (%j)', (changedFields) => {
    const { products, categories, changes } = setup();
    changes.productChanged({ eventId: 'e', occurredAt: 'now', productId: 'p', changedFields });
    expect(products.mock.calls).toEqual([[{ salesChannelIds: null, entityIds: ['p'] }]]);
    expect(categories).not.toHaveBeenCalled();
  });

  it('reports a created category by id, and an updated or deleted one as the whole type', () => {
    const { products, categories, changes } = setup();
    changes.categoryCreated({ categoryId: 'c' });
    changes.categoryMoved();
    changes.categoryDeleted();
    expect(categories.mock.calls).toEqual([[{ salesChannelIds: null, entityIds: ['c'] }], [EVERYTHING], [EVERYTHING]]);
    expect(products).not.toHaveBeenCalled();
  });

  it('reports a membership change on its channel, for its own entity types only', () => {
    const { products, categories, changes } = setup();
    changes.membershipChanged({ channelId: 'ch', entityType: 'product', entityId: 'p', op: 'add' });
    changes.membershipChanged({ channelId: 'ch', entityType: 'category', entityId: 'c', op: 'remove' });
    changes.membershipChanged({ channelId: 'ch', entityType: 'cms-page', entityId: 'x', op: 'add' });
    expect(products.mock.calls).toEqual([[{ salesChannelIds: ['ch'], entityIds: ['p'] }]]);
    expect(categories.mock.calls).toEqual([[{ salesChannelIds: ['ch'], entityIds: null }]]);
  });

  it('reports both types whole after an import, and nothing for a payload that names nothing', () => {
    const { products, categories, changes } = setup();
    changes.productChanged({});
    changes.categoryCreated({});
    expect(products).not.toHaveBeenCalled();
    expect(categories).not.toHaveBeenCalled();
    changes.imported();
    expect(products.mock.calls).toEqual([[EVERYTHING]]);
    expect(categories.mock.calls).toEqual([[EVERYTHING]]);
  });

  it('reaches nobody and throws nothing before seo connects the sources', () => {
    const products = createProductsSitemapSource({} as never);
    const categories = createCategoriesSitemapSource({} as never);
    const changes = createCatalogSitemapChanges(() => ({ products, categories }));
    expect(() => changes.imported()).not.toThrow();
    const notify = vi.fn();
    products.connect(notify);
    changes.productChanged({ productId: 'p' });
    expect(notify).toHaveBeenCalledTimes(1);
  });
});
