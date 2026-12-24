import { describe, expect, it, vi } from 'vitest';
import { SEO_PAGE_LOOKUP_CHUNK, seoPageExistenceLookup, type SeoPageExistenceSources } from './seo-page-existence.js';
import { checkSeoCells, seoColumnBinding, type SeoCellCheckInput } from './seo-file-columns.js';

/**
 * Spec 216 step A, review of #2959 — the page-existence lookup behind `checkCells`:
 * an absent owner module answers "none exists" rather than failing the call (fix 1), and no read
 * names more than {@link SEO_PAGE_LOOKUP_CHUNK} ids (fix 2).
 */
const ids = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);

function sources(present: (moduleId: string) => boolean = () => true) {
  const absent = () => {
    throw Object.assign(new Error('module is off'), { statusCode: 503 });
  };
  const deps = {
    isPresent: vi.fn(present),
    products: { findByIds: vi.fn(async (list: readonly string[]) => (present('catalog') ? list.map((id) => ({ id })) : absent())) },
    categories: { findByIds: vi.fn(async (list: readonly string[]) => (present('catalog') ? list.map((id) => ({ id })) : absent())) },
    pages: { findByIds: vi.fn(async (list: readonly string[]) => (present('cms') ? list.map((id) => ({ id })) : absent())) },
  };
  return deps as typeof deps & SeoPageExistenceSources;
}

describe('seoPageExistenceLookup — an absent owner answers none exists (review fix 1)', () => {
  it('with cms off a CMS page lookup answers the empty set and does not read the port', async () => {
    const deps = sources((moduleId) => moduleId !== 'cms');
    const found = await seoPageExistenceLookup(deps)('cms_page', ids(2));
    expect(found).toEqual(new Set());
    expect(deps.pages.findByIds).not.toHaveBeenCalled();
  });

  it('with catalog off a product or category lookup answers the empty set', async () => {
    const deps = sources((moduleId) => moduleId !== 'catalog');
    expect(await seoPageExistenceLookup(deps)('product', ids(1))).toEqual(new Set());
    expect(await seoPageExistenceLookup(deps)('category', ids(1))).toEqual(new Set());
    expect(deps.products.findByIds).not.toHaveBeenCalled();
    expect(deps.categories.findByIds).not.toHaveBeenCalled();
  });

  it('with cms off, a cell naming a CMS page is refused on its own and the other cells of the call are answered', async () => {
    const deps = sources((moduleId) => moduleId !== 'cms');
    const [page] = ids(1);
    // A binding that needs a CMS page — spec 220's canonical is the first real one.
    const bindings = new Map([
      [
        'canonicalTest',
        seoColumnBinding('canonicalTest', {
          needs: () => [{ entityType: 'cms_page', entityId: page! }],
          check: (cell, facts) => (facts.pageExists({ entityType: 'cms_page', entityId: page! }) ? { ok: true, op: cell.op } : { ok: false, code: 'not_found' }),
        }),
      ],
      ['title', seoColumnBinding('title', { check: (cell) => ({ ok: true, op: cell.op }) })],
    ]);
    const cell = (field: string): SeoCellCheckInput => ({
      page: { entityType: 'product', entityId: page! },
      scope: { kind: 'product', ref: { level: 'global' } },
      field,
      op: { op: 'set', value: 'x' },
    });
    const answers = await checkSeoCells(bindings, [cell('title'), cell('canonicalTest'), cell('title')], seoPageExistenceLookup(deps));
    expect(answers).toEqual([
      { ok: true, op: { op: 'set', value: 'x' } },
      { ok: false, code: 'not_found' },
      { ok: true, op: { op: 'set', value: 'x' } },
    ]);
  });
});

describe('at most 1 000 ids per read (review fix 2)', () => {
  it('the chunk size is 1 000', () => {
    expect(SEO_PAGE_LOOKUP_CHUNK).toBe(1000);
  });

  it('the lookup reads 2 001 ids in three reads of at most 1 000 and answers every one', async () => {
    const deps = sources();
    const all = ids(2001);
    const found = await seoPageExistenceLookup(deps)('product', all);
    expect(deps.products.findByIds).toHaveBeenCalledTimes(3);
    expect(deps.products.findByIds.mock.calls.map(([list]) => list.length)).toEqual([1000, 1000, 1]);
    expect(found.size).toBe(2001);
  });

  it('checkSeoCells asks the lookup for 2 001 ids of one page type in three calls of at most 1 000', async () => {
    const all = ids(2001);
    const lookup = vi.fn(async (_type: string, list: readonly string[]) => new Set(list));
    const bindings = new Map([
      [
        'needsPage',
        seoColumnBinding('needsPage', {
          needs: (cell) => [cell.page],
          check: (cell, facts) => (facts.pageExists(cell.page) ? { ok: true, op: cell.op } : { ok: false, code: 'not_found' }),
        }),
      ],
    ]);
    const cells = all.map(
      (entityId): SeoCellCheckInput => ({
        page: { entityType: 'product', entityId },
        scope: { kind: 'product', ref: { level: 'global' } },
        field: 'needsPage',
        op: { op: 'set', value: 'x' },
      }),
    );
    const answers = await checkSeoCells(bindings, cells, lookup);
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(lookup.mock.calls.map(([, list]) => list.length)).toEqual([1000, 1000, 1]);
    expect(answers.every((answer) => answer.ok)).toBe(true);
  });
});
