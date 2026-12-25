'use server';

import { revalidatePath } from 'next/cache';
import { productReviewCreateInputSchema, productReviewReportInputSchema, productReviewUpdateInputSchema } from '@endora-commerce/contracts';
import {
  createReview,
  deleteOwnReview,
  getRequestConsent,
  grantRequestConsent,
  reportReview,
  updateOwnReview,
  withdrawRequestConsent,
} from '../api/product-reviews';
import { localeRedirect } from '../i18n/navigation';
import {
  REQUEST_CONSENT_ERRORS,
  REVIEW_ERRORS,
  reviewFieldErrors,
  reviewValuesFrom,
  type ReportReviewState,
  type ReviewFormState,
} from '../reviews/review-form-state';
import { getServerContext } from '../server-context';
import { getSessionCookie } from '../session';

/**
 * The customer's writes about reviews (`specs/215-product-reviews/` FR-010, FR-018, US5). A form's
 * action answers as state, so the form keeps what was typed; a deletion redirects back to the list
 * with a code.
 * The API decides everything: whose review it is, its moderation and its badge.
 */

const PAGE = '/account/reviews';

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

/** Refreshes nothing: the page would answer "already reviewed" and take the form's message away. */
export async function createReviewAction(_previous: ReviewFormState, formData: FormData): Promise<ReviewFormState> {
  const values = reviewValuesFrom(formData);
  const refused = (error: string, fields = {}): ReviewFormState => ({ kind: 'refused', error, fields, values });
  const session = await getSessionCookie();
  if (!session) return refused('UNAUTHORIZED');
  const parsed = productReviewCreateInputSchema.safeParse({ ...values, productId: field(formData, 'productId') });
  if (!parsed.success) return refused('VALIDATION_FAILED', reviewFieldErrors(parsed.error.issues));
  const { ctx } = await getServerContext();
  try {
    const review = await createReview(session, ctx, parsed.data);
    return { kind: 'saved', status: review.status };
  } catch (err) {
    return refused(REVIEW_ERRORS.failureCode(err, 'SAVE_FAILED'));
  }
}

export async function reportReviewAction(_previous: ReportReviewState, formData: FormData): Promise<ReportReviewState> {
  const session = await getSessionCookie();
  if (!session) return { kind: 'refused', error: 'UNAUTHORIZED' };
  const parsed = productReviewReportInputSchema.safeParse({ reason: field(formData, 'reason') });
  if (!parsed.success) return { kind: 'refused', error: 'REASON_REQUIRED' };
  const { ctx } = await getServerContext();
  try {
    await reportReview(session, ctx, field(formData, 'reviewId'), parsed.data);
    return { kind: 'sent' };
  } catch (err) {
    return { kind: 'refused', error: REVIEW_ERRORS.failureCode(err, 'FAILED') };
  }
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
  let target = `${PAGE}?deleted=1`;
  try {
    await deleteOwnReview(session, ctx, field(formData, 'reviewId'));
  } catch (err) {
    target = `${PAGE}?error=${REVIEW_ERRORS.failureCode(err, 'DELETE_FAILED')}`;
  }
  revalidatePath(PAGE);
  // Outside the `try`: `redirect` throws by design.
  return await localeRedirect(target);
}

/**
 * Agrees to e-mails asking for a review, or withdraws: the box as it was saved. A consent that is active
 * already is not given again: the API could refuse it, and nothing would change. Withdrawing one that is
 * not active is the API's to answer the same way.
 */
export async function saveRequestConsentAction(formData: FormData): Promise<void> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect(`/login?next=${PAGE}`);
  const { ctx } = await getServerContext();
  const agreed = formData.get('reviewRequestConsent') !== null;
  let target = agreed ? `${PAGE}?status=requests-on` : `${PAGE}?status=requests-off`;
  try {
    if (!agreed) await withdrawRequestConsent(session, ctx);
    else if (!(await getRequestConsent(session, ctx).catch(() => null))?.active) {
      await grantRequestConsent(session, ctx, { source: 'account', textHash: field(formData, 'textHash') });
    }
  } catch (err) {
    target = `${PAGE}?requestsError=${REQUEST_CONSENT_ERRORS.failureCode(err, agreed ? 'SAVE_FAILED' : 'WITHDRAW_FAILED')}`;
  }
  revalidatePath(PAGE);
  return await localeRedirect(target);
}
