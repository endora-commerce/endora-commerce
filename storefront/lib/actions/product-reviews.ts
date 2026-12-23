'use server';

import { revalidatePath } from 'next/cache';
import { productReviewUpdateInputSchema } from '@endora-commerce/contracts';
import { deleteOwnReview, updateOwnReview } from '../api/product-reviews';
import { localeRedirect } from '../i18n/navigation';
import { REVIEW_ERRORS, reviewFieldErrors, reviewValuesFrom, type ReviewFormState } from '../reviews/review-form-state';
import { getServerContext } from '../server-context';
import { getSessionCookie } from '../session';

/**
 * The customer's writes on their own reviews (`specs/215-product-reviews/` FR-018). An edit answers as
 * action state, so the form keeps what was typed; a deletion redirects back to the list with a code.
 * The API decides everything: whose review it is, its moderation and its badge.
 */

const PAGE = '/account/reviews';

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

export async function updateReviewAction(_previous: ReviewFormState, formData: FormData): Promise<ReviewFormState> {
  const values = reviewValuesFrom(formData);
  const refused = (error: string, fields = {}): ReviewFormState => ({ kind: 'refused', error, fields, values });
  const session = await getSessionCookie();
  if (!session) return refused('UNAUTHORIZED');
  const parsed = productReviewUpdateInputSchema.safeParse({
    ...values,
    expectedVersion: Number(field(formData, 'expectedVersion')),
  });
  if (!parsed.success) return refused('VALIDATION_FAILED', reviewFieldErrors(parsed.error.issues));
  const { ctx } = await getServerContext();
  try {
    const review = await updateOwnReview(session, ctx, field(formData, 'reviewId'), parsed.data);
    revalidatePath(PAGE);
    return { kind: 'saved', status: review.status };
  } catch (err) {
    return refused(REVIEW_ERRORS.failureCode(err, 'SAVE_FAILED'));
  }
}

export async function deleteReviewAction(formData: FormData): Promise<void> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect(`/login?next=${PAGE}`);
  const { ctx } = await getServerContext();
  let failure: string | null = null;
  try {
    await deleteOwnReview(session, ctx, field(formData, 'reviewId'));
  } catch (err) {
    failure = REVIEW_ERRORS.failureCode(err, 'DELETE_FAILED');
  }
  revalidatePath(PAGE);
  // Outside the `try`: `redirect` throws by design.
  return await localeRedirect(failure ? `${PAGE}?error=${failure}` : `${PAGE}?deleted=1`);
}
