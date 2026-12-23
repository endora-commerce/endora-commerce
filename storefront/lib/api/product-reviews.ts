// Server-only client of the product reviews' storefront API
// (`specs/215-product-reviews/contracts/storefront-api.md` §2). Every route here is the signed-in
// customer's own, so each call forwards the session, and nothing is cached.

import type { ProductReviewOwn, ProductReviewOwnPage, ProductReviewUpdateInput } from '@endora-commerce/contracts';
import type { RequestContext } from './client';
import { apiGetAuthed, apiMutate } from './mutations';

const OWN_REVIEWS = '/api/v1/me/product-reviews';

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
