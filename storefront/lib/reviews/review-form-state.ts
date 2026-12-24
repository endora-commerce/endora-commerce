import type { ProductReviewOwn } from '@endora-commerce/contracts';
import type { MessageKey } from '../i18n/messages';
import type { ValidatorIssue } from '../account/address-errors';
import { defineUrlErrors } from '../url-errors';

/**
 * What the review form and the customer's review list say about a write
 * (`specs/215-product-reviews/contracts/storefront-rendering.md` §2, §5). **A code travels, never a
 * sentence** (`lib/url-errors.ts`), and a code this table does not name reads as the generic failure.
 */
export const REVIEW_ERRORS = defineUrlErrors({
  api: {
    PRODUCT_NOT_FOUND: 'reviews.error.PRODUCT_NOT_FOUND',
    PRODUCT_REVIEWS_NOT_OFFERED: 'reviews.error.PRODUCT_REVIEWS_NOT_OFFERED',
    PRODUCT_REVIEW_ALREADY_EXISTS: 'reviews.error.PRODUCT_REVIEW_ALREADY_EXISTS',
    PRODUCT_REVIEW_OWN_REVIEW: 'reviews.error.PRODUCT_REVIEW_OWN_REVIEW',
    PRODUCT_REVIEW_PURCHASE_REQUIRED: 'reviews.error.PRODUCT_REVIEW_PURCHASE_REQUIRED',
    PRODUCT_REVIEW_NOT_FOUND: 'reviews.error.PRODUCT_REVIEW_NOT_FOUND',
    PRODUCT_REVIEW_ON_BEHALF_REFUSED: 'reviews.error.PRODUCT_REVIEW_ON_BEHALF_REFUSED',
    PRODUCT_REVIEW_RATE_LIMITED: 'reviews.error.PRODUCT_REVIEW_RATE_LIMITED',
    RATE_LIMITED: 'reviews.error.RATE_LIMITED',
    VERSION_CONFLICT: 'reviews.error.VERSION_CONFLICT',
    VALIDATION_FAILED: 'reviews.error.VALIDATION_FAILED',
    UNAUTHORIZED: 'reviews.error.SIGNED_OUT',
  },
  own: {
    REASON_REQUIRED: 'reviews.error.REASON_REQUIRED',
    SAVE_FAILED: 'reviews.error.SAVE_FAILED',
    DELETE_FAILED: 'reviews.error.DELETE_FAILED',
    FAILED: 'reviews.error.FAILED',
  },
  generic: 'FAILED',
});

/** What *E-mails asking for a review* in the customer's account says about a failed save or withdrawal. */
export const REQUEST_CONSENT_ERRORS = defineUrlErrors({
  api: {
    COMMUNICATION_CONSENT_TEXT_CHANGED: 'reviews.requests.error.TEXT_CHANGED',
    COMMUNICATION_CONSENT_ON_BEHALF_REFUSED: 'reviews.requests.error.ON_BEHALF',
    COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE: 'reviews.requests.error.NOT_OFFERED',
    PRODUCT_REVIEW_REQUESTS_NOT_OFFERED: 'reviews.requests.error.NOT_OFFERED',
    RATE_LIMITED: 'reviews.error.RATE_LIMITED',
    UNAUTHORIZED: 'reviews.error.SIGNED_OUT',
  },
  own: {
    SAVE_FAILED: 'reviews.requests.error.SAVE_FAILED',
    WITHDRAW_FAILED: 'reviews.requests.error.WITHDRAW_FAILED',
  },
  generic: 'SAVE_FAILED',
});

/** The longest texts the API takes (`productReviewCreateInputSchema`). */
export const REVIEW_LIMITS = { title: 120, body: 5000, displayName: 60 } as const;

/** The form's fields, by the name each posts, in the form's order. */
export const REVIEW_FIELDS = ['rating', 'title', 'body', 'displayName'] as const;
export type ReviewField = (typeof REVIEW_FIELDS)[number];

export interface ReviewFormValues {
  /** `null` until one is chosen. */
  readonly rating: number | null;
  readonly title: string;
  readonly body: string;
  readonly displayName: string;
}

export type ReviewFieldErrors = Partial<Record<ReviewField, MessageKey>>;

/** What a review form's server action answers through `useActionState`. */
export type ReviewFormState =
  | { readonly kind: 'idle' }
  /** What was typed comes back, for a browser without JavaScript. */
  | { readonly kind: 'refused'; readonly error: string; readonly fields: ReviewFieldErrors; readonly values: ReviewFormValues }
  | { readonly kind: 'saved'; readonly status: ProductReviewOwn['status'] };

export const IDLE_REVIEW_FORM: ReviewFormState = { kind: 'idle' };

/** What the report form's server action answers. */
export type ReportReviewState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'refused'; readonly error: string }
  | { readonly kind: 'sent' };

/** What the form posted. A textarea posts its line breaks as CR LF; one break is one character here. */
export function reviewValuesFrom(formData: FormData): ReviewFormValues {
  const text = (name: string): string => {
    const value = formData.get(name);
    return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
  };
  const rating = Number(text('rating'));
  return {
    rating: Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : null,
    title: text('title'),
    body: text('body'),
    displayName: text('displayName'),
  };
}

/** The sentence of each field the published schema refuses; the validator's own text is never read. */
export function reviewFieldErrors(issues: readonly ValidatorIssue[]): ReviewFieldErrors {
  const errors: ReviewFieldErrors = {};
  for (const issue of issues) {
    const field = REVIEW_FIELDS.find((name) => name === issue.path[0]);
    if (!field || errors[field]) continue;
    if (field === 'rating') errors.rating = 'reviews.form.field.rating';
    else if (issue.code === 'too_big') errors[field] = 'reviews.form.field.tooLong';
    else if (field === 'displayName') errors.displayName = 'reviews.form.field.displayName';
  }
  return errors;
}
