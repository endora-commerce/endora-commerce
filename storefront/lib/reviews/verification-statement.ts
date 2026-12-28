import {
  PRODUCT_REVIEW_REJECTION_REASONS,
  type ProductReviewModerationMode,
  type ProductReviewSubmissionPolicy,
  type ProductReviewVerificationExcludedTerm,
  type ProductReviewVerificationKeptTerm,
} from '@endora-commerce/contracts';
import { format } from '../i18n/format';
import type { MessageKey, Translator } from '../i18n/messages';

/**
 * Every term of the rule the backend verifies by (`PRODUCT_REVIEW_VERIFICATION_RULE`), in the order
 * the statement says them. A record, so a new term does not compile until it has a clause.
 */
const RULE: Record<`excludes.${ProductReviewVerificationExcludedTerm}` | `keeps.${ProductReviewVerificationKeptTerm}`, MessageKey> = {
  'keeps.deferred_payment': 'reviews.statement.rule.keeps.deferred_payment',
  'excludes.awaiting_payment': 'reviews.statement.rule.excludes.awaiting_payment',
  'excludes.payment_failed': 'reviews.statement.rule.excludes.payment_failed',
  'keeps.organisation_order': 'reviews.statement.rule.keeps.organisation_order',
  'excludes.cancelled': 'reviews.statement.rule.excludes.cancelled',
  'excludes.refunded_in_full': 'reviews.statement.rule.excludes.refunded_in_full',
  'excludes.returned_in_full': 'reviews.statement.rule.excludes.returned_in_full',
  'keeps.complaint_money_goods_kept': 'reviews.statement.rule.keeps.complaint_money_goods_kept',
  'keeps.partial_return': 'reviews.statement.rule.keeps.partial_return',
};

/**
 * The built-in statement on whether and how the shop checks that reviews come from customers who
 * bought the product (`specs/215-product-reviews/` FR-090, FR-091): composed from the same constants
 * the backend works by, so the text and the behaviour cannot drift apart unnoticed.
 */
export function verificationStatement(
  t: Translator,
  { policy, mode }: { policy: ProductReviewSubmissionPolicy; mode: ProductReviewModerationMode },
): string {
  const reasons = PRODUCT_REVIEW_REJECTION_REASONS.map((reason) => t(`reviews.statement.reason.${reason}`));
  return [
    t(`reviews.statement.opening.${policy}`),
    ...Object.values(RULE).map((key) => t(key)),
    t('reviews.statement.notVerified'),
    t('reviews.statement.imported'),
    t(`reviews.statement.moderation.${mode}`),
    format(t('reviews.statement.closing'), {
      reasons: `${reasons.slice(0, -1).join(', ')}${t('reviews.statement.lastReason')}${reasons.at(-1)!}`,
    }),
  ].join(' ');
}
