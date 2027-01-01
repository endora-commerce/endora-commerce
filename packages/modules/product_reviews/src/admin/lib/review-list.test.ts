import { describe, expect, it } from 'vitest';
import { productReviewAdminListQuerySchema, type ProductReviewAdminRow } from '@endora-commerce/contracts';
import {
  DEFAULT_REVIEW_FILTERS,
  bulkIdsOf,
  bulkDecisionBlocked,
  pendingAge,
  ratingControlsOffered,
  reviewListQuery,
  sortOptionsFor,
  type ReviewListFilters,
} from './review-list.js';

/**
 * The review list's rules that need no DOM (`specs/215-product-reviews/contracts/admin-surfaces.md`
 * §2; FR-020, FR-022, FR-094; review S7). The screens are the host's
 * `admin/test/modules/product_reviews/`.
 */

const filters = (overrides: Partial<ReviewListFilters> = {}): ReviewListFilters => ({ ...DEFAULT_REVIEW_FILTERS, ...overrides });
const params = (query: string): Record<string, string> => Object.fromEntries(new URLSearchParams(query.replace(/^\?/, '')));

describe('the review list query', () => {
  it('opens on the pending queue, oldest first, page 1', () => {
    expect(DEFAULT_REVIEW_FILTERS.status).toBe('pending');
    expect(params(reviewListQuery(filters(), {}, { page: 1, pageSize: 25 }))).toEqual({
      status: 'pending',
      sort: 'oldest',
      page: '1',
      pageSize: '25',
    });
  });

  it('never sends a rating filter or a rating sort on the pending queue, whatever the state holds', () => {
    const query = reviewListQuery(filters({ rating: 1, sort: 'rating_asc' }), {}, { page: 1, pageSize: 25 });
    expect(params(query)).toEqual({ status: 'pending', sort: 'oldest', page: '1', pageSize: '25' });
    // What it sends, the API accepts.
    expect(productReviewAdminListQuerySchema.safeParse(params(query)).success).toBe(true);
  });

  it('sends the rating filter and sort on the other tabs, and every other filter', () => {
    const query = reviewListQuery(
      filters({
        status: 'approved',
        rating: 2,
        sort: 'rating_desc',
        salesChannelId: '00000000-0000-4000-8000-000000000c01',
        language: 'pl',
        verification: 'order',
        source: 'import',
        reportedOnly: true,
        q: '  oak ',
      }),
      {},
      { page: 3, pageSize: 50 },
    );
    expect(params(query)).toEqual({
      status: 'approved',
      rating: '2',
      sort: 'rating_desc',
      salesChannelId: '00000000-0000-4000-8000-000000000c01',
      language: 'pl',
      verification: 'order',
      source: 'import',
      reported: 'true',
      q: 'oak',
      page: '3',
      pageSize: '50',
    });
    expect(productReviewAdminListQuerySchema.safeParse(params(query)).success).toBe(true);
  });

  it('sends a search only from two characters, as the API requires', () => {
    expect(params(reviewListQuery(filters({ q: ' a ' }), {}, { page: 1, pageSize: 25 }))).not.toHaveProperty('q');
  });

  it('sends the chosen product, on the pending queue too, and it blocks no bulk decision', () => {
    const product = '00000000-0000-4000-8000-000000000101';
    const chosen = filters({ productId: product });
    const query = params(reviewListQuery(chosen, {}, { page: 1, pageSize: 25 }));
    expect(query).toMatchObject({ status: 'pending', productId: product });
    expect(productReviewAdminListQuerySchema.safeParse(query).success).toBe(true);
    expect(bulkDecisionBlocked(chosen)).toBe(false);
    expect(bulkDecisionBlocked({ ...chosen, status: 'approved' })).toBe(false);
  });

  it('adds the record a tab is scoped to, and the reported scope of the Reported page', () => {
    const product = '00000000-0000-4000-8000-000000000101';
    const account = '00000000-0000-4000-8000-0000000000a1';
    expect(params(reviewListQuery(filters({ status: 'all' }), { productId: product }, { page: 1, pageSize: 25 }))).toMatchObject({
      status: 'all',
      productId: product,
    });
    expect(params(reviewListQuery(filters({ status: 'all' }), { customerAccountId: account }, { page: 1, pageSize: 25 }))).toMatchObject({
      customerAccountId: account,
    });
    expect(params(reviewListQuery(filters({ status: 'all' }), { reported: true }, { page: 1, pageSize: 25 }))).toMatchObject({
      reported: 'true',
    });
  });
});

describe('the rating controls (review S7)', () => {
  it('are offered on every tab but Pending', () => {
    expect(ratingControlsOffered('pending')).toBe(false);
    for (const status of ['approved', 'rejected', 'all'] as const) expect(ratingControlsOffered(status)).toBe(true);
  });

  it('take the rating sorts out of the pending queue’s sort options', () => {
    expect(sortOptionsFor('pending')).toEqual(['oldest', 'newest', 'reports_desc']);
    expect(sortOptionsFor('approved')).toEqual(['newest', 'oldest', 'rating_asc', 'rating_desc', 'reports_desc']);
  });

  it('block bulk reject while a rating filter or a rating sort is active, and only then', () => {
    expect(bulkDecisionBlocked(filters({ status: 'approved' }))).toBe(false);
    expect(bulkDecisionBlocked(filters({ status: 'approved', rating: 1 }))).toBe(true);
    expect(bulkDecisionBlocked(filters({ status: 'all', sort: 'rating_asc' }))).toBe(true);
    expect(bulkDecisionBlocked(filters({ status: 'rejected', sort: 'rating_desc' }))).toBe(true);
    expect(bulkDecisionBlocked(filters({ status: 'all', sort: 'reports_desc' }))).toBe(false);
    // Pending sends neither, so nothing there blocks it.
    expect(bulkDecisionBlocked(filters({ status: 'pending', rating: 1, sort: 'rating_asc' }))).toBe(false);
  });
});

describe('a bulk request', () => {
  const row = (id: string, version: number): ProductReviewAdminRow => ({ id, version }) as ProductReviewAdminRow;

  it('names each selected review with the version the list loaded, in list order', () => {
    const rows = [row('a', 3), row('b', 1), row('c', 7)];
    expect(bulkIdsOf(rows, new Set(['c', 'a']))).toEqual([
      { id: 'a', expectedVersion: 3 },
      { id: 'c', expectedVersion: 7 },
    ]);
  });

  it('names no review that is not on the page: there is no "select all matching"', () => {
    expect(bulkIdsOf([row('a', 1)], new Set(['a', 'elsewhere']))).toEqual([{ id: 'a', expectedVersion: 1 }]);
  });
});

describe('the age of the oldest pending review', () => {
  const now = new Date('2026-12-23T12:00:00.000Z');

  it('is null when nothing waits', () => {
    expect(pendingAge(null, now)).toBeNull();
  });

  it('counts minutes, then hours, then days', () => {
    expect(pendingAge('2026-12-23T11:59:40.000Z', now)).toEqual({ unit: 'minute', count: 1 });
    expect(pendingAge('2026-12-23T11:15:00.000Z', now)).toEqual({ unit: 'minute', count: 45 });
    expect(pendingAge('2026-12-23T07:00:00.000Z', now)).toEqual({ unit: 'hour', count: 5 });
    expect(pendingAge('2026-12-20T11:00:00.000Z', now)).toEqual({ unit: 'day', count: 3 });
  });
});
