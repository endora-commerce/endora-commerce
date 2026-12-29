// Server-only client of the product reviews' storefront API
// (`specs/215-product-reviews/contracts/storefront-api.md`). The two public reads (§1) depend on the
// audience, so a signed-in reader's are not cached; a visitor's carry the tags the backend drops. The
// listing setting (#2973) is the channel's alone and is cached per channel for every reader.
// Every other route (§2) is the signed-in customer's own.

import {
  PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS as TAGS,
  productReviewsListingSchema,
  productReviewsPageSchema,
  productReviewSummariesResponseSchema,
  type ProductReviewCreateInput,
  type ProductReviewEligibility,
  type ProductReviewOwn,
  type ProductReviewOwnPage,
  type ProductReviewReportInput,
  type ProductReviewRequestConsentGrant,
  type ProductReviewRequestConsentState,
  type ProductReviewsPage,
  type ProductReviewSummariesResponse,
  type ProductReviewUpdateInput,
} from '@endora-commerce/contracts';
import { apiGet, apiGetForViewer, type RequestContext } from './client';
import { apiGetAuthed, apiMutate } from './mutations';

const REVIEWS = '/api/v1/product-reviews';
const OWN_REVIEWS = '/api/v1/me/product-reviews';
const REQUEST_CONSENT = `${OWN_REVIEWS}/request-consent`;

/**
 * One page of a product's published reviews, with its summary and what the statement needs. An answer
 * of another shape is a failed read, which the page leaves out.
 */
export async function getProductReviewsPage(productId: string, page: number, ctx: RequestContext): Promise<ProductReviewsPage> {
  const { data } = await apiGetForViewer<{ data: unknown }>(
    `${REVIEWS}/products/${encodeURIComponent(productId)}?page=${page}`,
    ctx,
    { revalidate: 60, tags: [TAGS.product(productId), TAGS.all] },
  );
  return productReviewsPageSchema.parse(data);
}

/** The average and count of each of up to 60 products; one without reviews is absent. */
export async function getProductReviewSummaries(
  productIds: readonly string[],
  ctx: RequestContext,
): Promise<ProductReviewSummariesResponse['summaries']> {
  const { data } = await apiGetForViewer<{ data: unknown }>(
    `${REVIEWS}/summaries?productIds=${productIds.map(encodeURIComponent).join(',')}`,
    ctx,
    { revalidate: 60, tags: [TAGS.summaries, TAGS.all] },
  );
  return productReviewSummariesResponseSchema.parse(data).summaries;
}

/**
 * Whether lists of products on the request's channel show averages (#2973): the same for every reader of
 * the channel, so cached per channel. The backend drops `TAGS.all` when either setting behind it changes.
 */
export async function getProductReviewsListing(ctx: RequestContext): Promise<boolean> {
  const { data } = await apiGet<{ data: unknown }>(`${REVIEWS}/listing`, ctx, {
    revalidate: 300,
    tags: [TAGS.all, `channel:${ctx.salesChannelCode ?? 'default'}`],
  });
  return productReviewsListingSchema.parse(data).listingStars;
}

/** What the signed-in customer may do with a product's reviews. */
export async function getReviewEligibility(
  sessionCookie: string,
  ctx: RequestContext,
  productId: string,
): Promise<ProductReviewEligibility> {
  return await apiGetAuthed<ProductReviewEligibility>({
    path: `${REVIEWS}/products/${encodeURIComponent(productId)}/eligibility`,
    sessionCookie,
    ctx,
  });
}

/** Writes a review; throws on a refusal. */
export async function createReview(
  sessionCookie: string,
  ctx: RequestContext,
  input: ProductReviewCreateInput,
): Promise<ProductReviewOwn> {
  const { data } = await apiMutate<ProductReviewOwn>({ method: 'POST', path: REVIEWS, body: input, sessionCookie, ctx });
  if (data === null) throw new Error('product_reviews: a new review answered without it');
  return data;
}

/** Reports a published review; throws on a refusal. */
export async function reportReview(
  sessionCookie: string,
  ctx: RequestContext,
  id: string,
  input: ProductReviewReportInput,
): Promise<void> {
  await apiMutate<null>({ method: 'POST', path: `${REVIEWS}/${encodeURIComponent(id)}/reports`, body: input, sessionCookie, ctx });
}

/** One page of the customer's own reviews, newest first, on every sales channel. */
export async function listOwnReviews(sessionCookie: string, ctx: RequestContext, page: number): Promise<ProductReviewOwnPage> {
  return await apiGetAuthed<ProductReviewOwnPage>({ path: `${OWN_REVIEWS}?page=${page}`, sessionCookie, ctx });
}

/** Saves the author's edit; throws on a refusal. */
export async function updateOwnReview(
  sessionCookie: string,
  ctx: RequestContext,
  id: string,
  input: ProductReviewUpdateInput,
): Promise<ProductReviewOwn> {
  const { data } = await apiMutate<ProductReviewOwn>({
    method: 'PATCH',
    path: `${OWN_REVIEWS}/${encodeURIComponent(id)}`,
    body: input,
    sessionCookie,
    ctx,
  });
  if (data === null) throw new Error('product_reviews: an edit answered without the review');
  return data;
}

/** Deletes one of the author's reviews; throws on a refusal. */
export async function deleteOwnReview(sessionCookie: string, ctx: RequestContext, id: string): Promise<void> {
  await apiMutate<null>({ method: 'DELETE', path: `${OWN_REVIEWS}/${encodeURIComponent(id)}`, sessionCookie, ctx });
}

/** The customer's consent to e-mails asking for a review, with the text to show and its hash. */
export async function getRequestConsent(sessionCookie: string, ctx: RequestContext): Promise<ProductReviewRequestConsentState> {
  return await apiGetAuthed<ProductReviewRequestConsentState>({ path: REQUEST_CONSENT, sessionCookie, ctx });
}

/** Records the consent to the text whose hash `input` carries; throws on a refusal. */
export async function grantRequestConsent(
  sessionCookie: string,
  ctx: RequestContext,
  input: ProductReviewRequestConsentGrant,
): Promise<void> {
  await apiMutate<ProductReviewRequestConsentState>({ method: 'POST', path: REQUEST_CONSENT, body: input, sessionCookie, ctx });
}

/** Withdraws the consent; the same answer when none is active. */
export async function withdrawRequestConsent(sessionCookie: string, ctx: RequestContext): Promise<void> {
  await apiMutate<ProductReviewRequestConsentState>({ method: 'DELETE', path: REQUEST_CONSENT, sessionCookie, ctx });
}
