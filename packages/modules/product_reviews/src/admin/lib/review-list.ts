import type {
  ProductReviewAdminRow,
  ProductReviewAdminSort,
  ProductReviewSource,
  ProductReviewVerificationMarker,
} from '@endora-commerce/contracts';

/**
 * The review list's rules, kept apart from the screen so they can be read and tested without a DOM
 * (`specs/215-product-reviews/contracts/admin-surfaces.md` §2; FR-020, FR-022, FR-094; review S7).
 */

/** The list's tabs: the three statuses, and every review. */
export const REVIEW_STATUS_TABS = ['pending', 'approved', 'rejected', 'all'] as const;
export type ReviewStatusTab = (typeof REVIEW_STATUS_TABS)[number];

/** What the operator chose. `sort: null` is the tab's own order. */
export interface ReviewListFilters {
  readonly status: ReviewStatusTab;
  readonly productId: string | null;
  readonly salesChannelId: string | null;
  readonly language: string;
  readonly rating: number | null;
  readonly verification: ProductReviewVerificationMarker | null;
  readonly source: ProductReviewSource | null;
  readonly reportedOnly: boolean;
  readonly q: string;
  readonly sort: ProductReviewAdminSort | null;
}

/** The record a list is narrowed to: a product's or a customer's tab, or the Reported page. */
export interface ReviewListScope {
  readonly productId?: string;
  readonly customerAccountId?: string;
  readonly reported?: true;
}

export const DEFAULT_REVIEW_FILTERS: ReviewListFilters = {
  status: 'pending',
  productId: null,
  salesChannelId: null,
  language: '',
  rating: null,
  verification: null,
  source: null,
  reportedOnly: false,
  q: '',
  sort: null,
};

/** The API's shortest search (`productReviewAdminListQuerySchema.q`). */
const MIN_SEARCH_LENGTH = 2;

/**
 * Whether the rating filter and the rating sorts are offered. Never on the pending queue: it is
 * worked oldest first, never by rating, and the API refuses both there (FR-020, review S7).
 */
export function ratingControlsOffered(status: ReviewStatusTab): boolean {
  return status !== 'pending';
}

function isRatingSort(sort: ProductReviewAdminSort | null): boolean {
  return sort === 'rating_asc' || sort === 'rating_desc';
}

/** The tab's own order when the operator chose none: the queue oldest first, the rest newest first. */
export function defaultSortFor(status: ReviewStatusTab): ProductReviewAdminSort {
  return status === 'pending' ? 'oldest' : 'newest';
}

/** The sorts a tab offers, its own order first. */
export function sortOptionsFor(status: ReviewStatusTab): ProductReviewAdminSort[] {
  return status === 'pending'
    ? ['oldest', 'newest', 'reports_desc']
    : ['newest', 'oldest', 'rating_asc', 'rating_desc', 'reports_desc'];
}

/** The sort the request carries: the chosen one when the tab offers it, the tab's own otherwise. */
export function effectiveSort(filters: ReviewListFilters): ProductReviewAdminSort {
  if (filters.sort !== null && sortOptionsFor(filters.status).includes(filters.sort)) return filters.sort;
  return defaultSortFor(filters.status);
}

/**
 * Whether both bulk decisions are withheld: while the rows are narrowed or ordered by rating, selecting
 * the page and deciding it would approve or reject by rating in two clicks (FR-094).
 */
export function bulkDecisionBlocked(filters: ReviewListFilters): boolean {
  if (!ratingControlsOffered(filters.status)) return false;
  return filters.rating !== null || isRatingSort(effectiveSort(filters));
}

/** The query string of `GET /api/v1/admin/product-reviews`. */
export function reviewListQuery(
  filters: ReviewListFilters,
  scope: ReviewListScope,
  paging: { readonly page: number; readonly pageSize: number },
): string {
  const params = new URLSearchParams();
  params.set('status', filters.status);
  if (filters.salesChannelId) params.set('salesChannelId', filters.salesChannelId);
  const language = filters.language.trim();
  if (language) params.set('language', language);
  if (filters.rating !== null && ratingControlsOffered(filters.status)) params.set('rating', String(filters.rating));
  if (filters.verification) params.set('verification', filters.verification);
  if (filters.source) params.set('source', filters.source);
  if (filters.reportedOnly || scope.reported) params.set('reported', 'true');
  const productId = scope.productId ?? filters.productId;
  if (productId) params.set('productId', productId);
  if (scope.customerAccountId) params.set('customerAccountId', scope.customerAccountId);
  const q = filters.q.trim();
  if (q.length >= MIN_SEARCH_LENGTH) params.set('q', q);
  params.set('sort', effectiveSort(filters));
  params.set('page', String(paging.page));
  params.set('pageSize', String(paging.pageSize));
  return `?${params.toString()}`;
}

/**
 * The ids of a bulk request: the selected reviews on the page, each with the version the list loaded,
 * so a review changed since is refused rather than decided unread (PR B3b). Only rows on the page:
 * there is no "select all matching" (FR-094).
 */
export function bulkIdsOf(
  rows: readonly ProductReviewAdminRow[],
  selected: ReadonlySet<string>,
): Array<{ id: string; expectedVersion: number }> {
  return rows.filter((row) => selected.has(row.id)).map((row) => ({ id: row.id, expectedVersion: row.version }));
}

export interface PendingAge {
  readonly unit: 'minute' | 'hour' | 'day';
  readonly count: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long the oldest pending review has waited, in the largest whole unit; at least one minute. */
export function pendingAge(oldestPendingAt: string | null, now: Date): PendingAge | null {
  if (oldestPendingAt === null) return null;
  const waited = Math.max(0, now.getTime() - new Date(oldestPendingAt).getTime());
  if (waited >= DAY) return { unit: 'day', count: Math.floor(waited / DAY) };
  if (waited >= HOUR) return { unit: 'hour', count: Math.floor(waited / HOUR) };
  return { unit: 'minute', count: Math.max(1, Math.floor(waited / MINUTE)) };
}
