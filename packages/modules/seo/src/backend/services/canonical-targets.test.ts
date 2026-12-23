import { describe, expect, it, vi } from 'vitest';
import { MetaTagResolverService } from './meta-tag-resolver.service.js';

/** Feature 220 (`contracts/import-export-columns.md`) — which canonical targets exist, one read per call. */

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

function build(cmsPresent = true) {
  const owner = () => ({ findByIds: vi.fn(async (_ids: readonly string[], _options?: unknown) => [{ id: A }]) });
  const [products, categories, pages] = [owner(), owner(), owner()];
  const service = new MetaTagResolverService(
    {} as never,
    {} as never,
    products as never,
    categories as never,
    pages as never,
    {} as never,
    {} as never,
    (id) => id !== 'cms' || cmsPresent,
  );
  return { service, products, categories, pages };
}

describe('existingCanonicalTargets', () => {
  it('asks the owner once for all ids, live products and categories only', async () => {
    const { service, products, categories, pages } = build();
    for (const type of ['product', 'category', 'cms_page'] as const) {
      expect(await service.existingCanonicalTargets(type, [A, B])).toEqual(new Set([A]));
    }
    expect(products.findByIds.mock.calls).toEqual([[[A, B], { liveOnly: true }]]);
    expect(categories.findByIds.mock.calls).toEqual([[[A, B], { liveOnly: true }]]);
    expect(pages.findByIds.mock.calls).toEqual([[[A, B]]]);
  });

  it('answers a CMS page as missing while cms is off, without asking it', async () => {
    const { service, pages } = build(false);
    expect(await service.existingCanonicalTargets('cms_page', [A])).toEqual(new Set());
    expect(await service.canonicalTargetExists({ entityType: 'cms_page', entityId: A })).toBe(false);
    expect(pages.findByIds).not.toHaveBeenCalled();
  });
});
