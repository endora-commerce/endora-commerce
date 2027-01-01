import { describe, expect, it, vi } from 'vitest';
import type { CatalogProductRecord, CatalogProductVariantRecord } from '@endora-commerce/contracts';
import type { ProductFeedVisibilityNarrower } from '../product-visibility-refusal.js';
import { collectVisibleIssues, keepVisibleIssues, RUN_ISSUE_WALK_MAX_ROWS, type RunIssueCatalog } from './run-issue-visibility.js';

/**
 * `specs/202-product-visibility-rules/` T152 (FR-107, D30, FR-023, R9-W2, R9-N3) — which of a run's
 * recorded issues a restricted administrator may see. A feed-level row (no product, no variant) is
 * kept; a row is kept when its product exists, is visible, and its variant (if named) exists under
 * that product and is visible. Everything else — hidden, soft-deleted, gone, a variant of another
 * product, a variant with no product — is left out (fail-closed). Ids are compared lower-cased, the
 * catalog's spelling, so a row stored in upper case cannot read as hidden.
 */

const P_VISIBLE = 'aaaaaaaa-0000-4000-8000-00000000000a';
const P_HIDDEN = 'bbbbbbbb-0000-4000-8000-00000000000b';
const P_DELETED = 'cccccccc-0000-4000-8000-00000000000c';
const P_OTHER = 'dddddddd-0000-4000-8000-00000000000d';
const V_VISIBLE = 'eeeeeeee-0000-4000-8000-0000000000e1';
const V_HIDDEN = 'eeeeeeee-0000-4000-8000-0000000000e2';
const V_GONE = 'eeeeeeee-0000-4000-8000-0000000000e3';
const V_OF_OTHER = 'eeeeeeee-0000-4000-8000-0000000000e4';

interface Row {
  id: string;
  productId: string | null;
  variantId: string | null;
}

/** The catalog as the owner answers it: lower-case ids; `P_DELETED` is soft-deleted. */
function catalog() {
  const live = new Set([P_VISIBLE, P_HIDDEN, P_OTHER]);
  const variants: CatalogProductVariantRecord[] = [
    { id: V_VISIBLE, parentProductId: P_VISIBLE },
    { id: V_HIDDEN, parentProductId: P_VISIBLE },
    { id: V_OF_OTHER, parentProductId: P_OTHER },
  ] as unknown as CatalogProductVariantRecord[];
  const findByIds = vi.fn(async (ids: readonly string[], options?: { liveOnly?: boolean }) => {
    void options;
    return ids
      .map((id) => id.toLowerCase())
      .filter((id) => live.has(id))
      .map((id) => ({ id }) as unknown as CatalogProductRecord);
  });
  const listVariantsByProductIds = vi.fn(async (productIds: readonly string[]) => {
    const wanted = new Set(productIds.map((id) => id.toLowerCase()));
    return variants.filter((v) => wanted.has(v.parentProductId));
  });
  const port: RunIssueCatalog = { findByIds, listVariantsByProductIds } as unknown as RunIssueCatalog;
  return { port, findByIds, listVariantsByProductIds };
}

/** Answers the database's spelling (lower case) of the ids it lets through. */
function narrower(visibleProducts = [P_VISIBLE, P_OTHER], visibleVariants = [V_VISIBLE, V_OF_OTHER]) {
  const products = new Set(visibleProducts);
  const variants = new Set(visibleVariants);
  const visible = vi.fn(async (asked: { productIds?: readonly string[]; variantIds?: readonly string[] }) => ({
    productIds: new Set((asked.productIds ?? []).map((id) => id.toLowerCase()).filter((id) => products.has(id))),
    variantIds: new Set((asked.variantIds ?? []).map((id) => id.toLowerCase()).filter((id) => variants.has(id))),
  }));
  const value: ProductFeedVisibilityNarrower = { visible };
  return { narrower: value, visible };
}

const row = (id: string, productId: string | null, variantId: string | null = null): Row => ({ id, productId, variantId });

describe('keepVisibleIssues (spec 202 FR-107)', () => {
  it('keeps feed-level, visible-product and visible-variant rows; leaves out the rest', async () => {
    const rows = [
      row('feed-level', null),
      row('visible-product', P_VISIBLE),
      row('visible-variant', P_VISIBLE, V_VISIBLE),
      row('hidden-product', P_HIDDEN),
      row('hidden-variant-of-visible', P_VISIBLE, V_HIDDEN),
      row('soft-deleted-product', P_DELETED),
      row('variant-gone', P_VISIBLE, V_GONE),
      row('variant-of-another-product', P_VISIBLE, V_OF_OTHER),
      row('variant-without-product', null, V_VISIBLE),
    ];
    const { port } = catalog();
    const kept = await keepVisibleIssues(rows, narrower().narrower, port);
    expect(kept.map((r) => r.id)).toEqual(['feed-level', 'visible-product', 'visible-variant']);
    // Kept rows are the rows themselves, untouched.
    expect(kept[1]).toBe(rows[1]);
  });

  it('reads existence from the owner: products live only, variants of those live products', async () => {
    const { port, findByIds, listVariantsByProductIds } = catalog();
    await keepVisibleIssues([row('a', P_VISIBLE, V_VISIBLE), row('b', P_DELETED), row('c', P_HIDDEN)], narrower().narrower, port);
    expect(findByIds).toHaveBeenCalledTimes(1);
    expect(findByIds.mock.calls[0]![1]).toEqual({ liveOnly: true });
    expect(listVariantsByProductIds).toHaveBeenCalledTimes(1);
    expect([...listVariantsByProductIds.mock.calls[0]![0]].sort()).toEqual([P_HIDDEN, P_VISIBLE].sort());
  });

  it('one findByIds, one listVariantsByProductIds and one visible call per batch', async () => {
    const { port, findByIds, listVariantsByProductIds } = catalog();
    const { narrower: n, visible } = narrower();
    const rows = Array.from({ length: 50 }, (_, i) => row(`r${i}`, i % 2 ? P_VISIBLE : P_HIDDEN, i % 3 ? V_VISIBLE : null));
    await keepVisibleIssues(rows, n, port);
    expect(findByIds).toHaveBeenCalledTimes(1);
    expect(listVariantsByProductIds).toHaveBeenCalledTimes(1);
    expect(visible).toHaveBeenCalledTimes(1);
  });

  it('a batch of feed-level rows only reads nothing', async () => {
    const { port, findByIds, listVariantsByProductIds } = catalog();
    const { narrower: n, visible } = narrower();
    const rows = [row('a', null), row('b', null)];
    await expect(keepVisibleIssues(rows, n, port)).resolves.toEqual(rows);
    expect(findByIds).not.toHaveBeenCalled();
    expect(listVariantsByProductIds).not.toHaveBeenCalled();
    expect(visible).not.toHaveBeenCalled();
  });

  it('compares through the catalog’s spelling: an upper-case stored id is kept when visible, left out when hidden (R9-N3)', async () => {
    const { port } = catalog();
    const rows = [
      row('visible-upper', P_VISIBLE.toUpperCase()),
      row('visible-variant-upper', P_VISIBLE.toUpperCase(), V_VISIBLE.toUpperCase()),
      row('hidden-upper', P_HIDDEN.toUpperCase()),
      row('hidden-variant-upper', P_VISIBLE.toUpperCase(), V_HIDDEN.toUpperCase()),
    ];
    const kept = await keepVisibleIssues(rows, narrower().narrower, port);
    expect(kept.map((r) => r.id)).toEqual(['visible-upper', 'visible-variant-upper']);
  });

  it('a narrower that rejects ⇒ its own error, not caught (TM-22)', async () => {
    const { port } = catalog();
    const boom = new Error('scope read failed');
    await expect(keepVisibleIssues([row('a', P_VISIBLE)], { visible: async () => Promise.reject(boom) }, port)).rejects.toBe(boom);
  });
});

describe('collectVisibleIssues — the narrowed walk of the issue list (spec 202 FR-107, R9-W2)', () => {
  /** `n` rows, hidden when `hidden(i)`; pages are read by offset, as the route reads them. */
  function source(n: number, hidden: (i: number) => boolean) {
    const rows = Array.from({ length: n }, (_, i) => ({ i, hidden: hidden(i) }));
    const fetchPage = vi.fn(async (offset: number, limit: number) => rows.slice(offset, offset + limit));
    const keep = vi.fn(async (page: Array<{ i: number; hidden: boolean }>) => page.filter((r) => !r.hidden));
    return { fetchPage, keep };
  }

  it('walks past pages that are entirely hidden to the first visible row', async () => {
    // Five pages of two hidden rows precede the first visible one.
    const { fetchPage, keep } = source(14, (i) => i < 10);
    const kept = await collectVisibleIssues({ fetchPage, keep, limit: 1, pageSize: 2 });
    expect(kept.map((r) => r.i)).toEqual([10]);
    expect(fetchPage.mock.calls.map(([offset]) => offset)).toEqual([0, 2, 4, 6, 8, 10]);
  });

  it('stops as soon as `limit` rows are kept, and cuts the last page to `limit`', async () => {
    const { fetchPage, keep } = source(20, (i) => i % 2 === 0);
    const kept = await collectVisibleIssues({ fetchPage, keep, limit: 3, pageSize: 4 });
    expect(kept.map((r) => r.i)).toEqual([1, 3, 5]);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('answers what there is when the rows run out before `limit`', async () => {
    const { fetchPage, keep } = source(7, (i) => i !== 2 && i !== 6);
    const kept = await collectVisibleIssues({ fetchPage, keep, limit: 50, pageSize: 2 });
    expect(kept.map((r) => r.i)).toEqual([2, 6]);
    // The last page held one row, fewer than a page: the walk ends without another read.
    expect(fetchPage.mock.calls.map(([offset]) => offset)).toEqual([0, 2, 4, 6]);
  });

  it('a run with no issues reads one page and answers nothing', async () => {
    const { fetchPage, keep } = source(0, () => false);
    await expect(collectVisibleIssues({ fetchPage, keep, limit: 5, pageSize: 2 })).resolves.toEqual([]);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('reads in pages of 500 by default', async () => {
    const { fetchPage, keep } = source(1_200, (i) => i < 1_100);
    const kept = await collectVisibleIssues({ fetchPage, keep, limit: 2 });
    expect(kept.map((r) => r.i)).toEqual([1_100, 1_101]);
    expect(fetchPage.mock.calls).toEqual([
      [0, 500],
      [500, 500],
      [1_000, 500],
    ]);
  });

  // Spec 202 T167 (review round 1 addendum 3) — the page boundaries and the walk's bound.
  it('exactly 500 rows, all visible, limit 200: one read, the first 200', async () => {
    const { fetchPage, keep } = source(500, () => false);
    const kept = await collectVisibleIssues({ fetchPage, keep, limit: 200 });
    expect(kept.map((r) => r.i)).toEqual(Array.from({ length: 200 }, (_, i) => i));
    expect(fetchPage.mock.calls).toEqual([[0, 500]]);
  });

  it('exactly 500 rows, all hidden: a full page is not the end, one more read finds nothing', async () => {
    const { fetchPage, keep } = source(500, () => true);
    await expect(collectVisibleIssues({ fetchPage, keep, limit: 50 })).resolves.toEqual([]);
    expect(fetchPage.mock.calls).toEqual([
      [0, 500],
      [500, 500],
    ]);
  });

  it('501 rows, the only visible one the 501st: found on the second page', async () => {
    const { fetchPage, keep } = source(501, (i) => i !== 500);
    const kept = await collectVisibleIssues({ fetchPage, keep, limit: 50 });
    expect(kept.map((r) => r.i)).toEqual([500]);
    expect(fetchPage.mock.calls).toEqual([
      [0, 500],
      [500, 500],
    ]);
  });

  it('the limit applies after narrowing: every other row hidden, limit 200 ⇒ the first 200 visible', async () => {
    const { fetchPage, keep } = source(1_000, (i) => i % 2 === 0);
    const kept = await collectVisibleIssues({ fetchPage, keep, limit: 200 });
    expect(kept).toHaveLength(200);
    expect(kept.every((r) => !r.hidden)).toBe(true);
    expect(kept.map((r) => r.i)).toEqual(Array.from({ length: 200 }, (_, k) => 2 * k + 1));
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it(`reads at most RUN_ISSUE_WALK_MAX_ROWS rows, whatever the recorded issues (the cap setting has no maximum)`, async () => {
    expect(RUN_ISSUE_WALK_MAX_ROWS).toBe(20_000);
    const { fetchPage, keep } = source(RUN_ISSUE_WALK_MAX_ROWS + 1_000, (i) => i < RUN_ISSUE_WALK_MAX_ROWS);
    await expect(collectVisibleIssues({ fetchPage, keep, limit: 50 })).resolves.toEqual([]);
    expect(fetchPage).toHaveBeenCalledTimes(RUN_ISSUE_WALK_MAX_ROWS / 500);
    const read = fetchPage.mock.calls.reduce((sum, [, limit]) => sum + limit, 0);
    expect(read).toBe(RUN_ISSUE_WALK_MAX_ROWS);
  });
});
