import {
  PRODUCT_REVIEW_SUMMARIES_MAX_IDS,
  type ProductReviewEligibility,
  type ProductReviewSummariesResponse,
  type ProductReviewsPage,
} from '@endora-commerce/contracts';
import type { RequestContext } from '../api/client';
import type { ModulePresenceSet } from '../api/module-presence';
import { getProductReviewsListing, getProductReviewsPage, getProductReviewSummaries, getReviewEligibility } from '../api/product-reviews';
import { getSessionCookie } from '../session';
import { readCount } from '../url-typed-values';

/**
 * What pages of the catalogue read about reviews (`specs/215-product-reviews/`). Reviews are an
 * optional part of such a page: nothing is asked while the module is off, and a read that fails or
 * takes too long leaves its own part out. No read here ever rejects.
 */

/** The product page streams its reviews, so this only bounds how long their place stays open. */
const PAGE_WAIT_MS = 3_000;
/** A listing waits for its averages before it is sent: the channel's setting and the averages together. */
const LISTING_WAIT_MS = 500;
/** The highest page the API takes (`productReviewsPageQuerySchema`). */
const MAX_PAGE = 10_000;

export interface ProductReviewsData {
  readonly page: ProductReviewsPage;
  readonly signedIn: boolean;
  /** What the signed-in customer may do; `null` for a visitor, or when it could not be read. */
  readonly eligibility: ProductReviewEligibility | null;
}
/** A started read. It resolves to `null` where the page shows no reviews. */
export type ProductReviewsRead = Promise<ProductReviewsData | null>;
export type ProductRatings = ProductReviewSummariesResponse['summaries'];

interface Scope {
  ctx: RequestContext;
  modules: ModulePresenceSet;
}

/** Starts reading a product's reviews; `null` while the module is off. `rawPage` is `?reviewsPage=`. */
export function startProductReviews(
  productId: string,
  rawPage: string | string[] | undefined,
  { ctx, modules }: Scope,
): ProductReviewsRead | null {
  if (!modules.isPresent('product_reviews')) return null;
  return settledWithin(PAGE_WAIT_MS, readReviews(productId, pageNumber(rawPage), ctx), null);
}

/** A whole page number the API takes; anything else is the first page. */
function pageNumber(raw: string | string[] | undefined): number {
  const page = typeof raw === 'string' ? readCount(raw) : null;
  return page === null || page < 1 ? 1 : Math.min(page, MAX_PAGE);
}

async function readReviews(productId: string, wanted: number, ctx: RequestContext): Promise<ProductReviewsData | null> {
  const session = await getSessionCookie();
  const [first, eligibility] = await Promise.all([
    getProductReviewsPage(productId, wanted, ctx),
    session ? getReviewEligibility(session, ctx, productId).catch(() => null) : null,
  ]);
  if (!first.offered) return null;
  // An address past the end shows the last page, so the list and the stated count still agree.
  const page = first.pageCount > 0 && wanted > first.pageCount ? await getProductReviewsPage(productId, first.pageCount, ctx) : first;
  return { page, signedIn: session !== null, eligibility };
}

/**
 * The averages of the listed products that have reviews, by product id. A channel whose lists show no
 * averages is asked for none (#2973); a setting that cannot be read asks for them as before.
 */
export async function readProductRatings(productIds: readonly string[], { ctx, modules }: Scope): Promise<ProductRatings> {
  if (productIds.length === 0 || !modules.isPresent('product_reviews')) return {};
  // One limit for the setting and the averages together: the setting adds no time to the list.
  return await settledWithin(LISTING_WAIT_MS, readListedRatings(productIds, ctx), {});
}

/**
 * Starts reading the averages of a page's tiles, for a page that is sent without waiting for them
 * (issue #3053); `null` while the module is off, or with no product.
 */
export function startProductRatings(productIds: readonly string[], scope: Scope): Promise<ProductRatings> | null {
  if (productIds.length === 0 || !scope.modules.isPresent('product_reviews')) return null;
  return readProductRatings(productIds, scope);
}

async function readListedRatings(productIds: readonly string[], ctx: RequestContext): Promise<ProductRatings> {
  const shown = await getProductReviewsListing(ctx).catch(() => true);
  if (!shown) return {};
  const chunks: string[][] = [];
  for (let start = 0; start < productIds.length; start += PRODUCT_REVIEW_SUMMARIES_MAX_IDS) {
    chunks.push(productIds.slice(start, start + PRODUCT_REVIEW_SUMMARIES_MAX_IDS));
  }
  const parts = await Promise.all(chunks.map((ids) => getProductReviewSummaries(ids, ctx)));
  return Object.assign({}, ...parts) as ProductRatings;
}

/** The read's answer, or `otherwise` when it fails or is not there in time. */
export async function settledWithin<T>(ms: number, read: Promise<T>, otherwise: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(otherwise), ms);
  });
  try {
    return await Promise.race([read, late]);
  } catch {
    return otherwise;
  } finally {
    clearTimeout(timer);
  }
}
