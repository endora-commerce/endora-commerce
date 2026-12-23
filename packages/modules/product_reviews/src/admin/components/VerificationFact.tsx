import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { ProductReviewAdminRow } from '@endora-commerce/contracts';
import { formatDateTime } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { verificationLabels } from '../lib/labels.js';

/**
 * Whether a review's purchase is confirmed (`specs/215-product-reviews/contracts/admin-api.md`, *The
 * verifying order*):
 *
 * - confirmed by an order: *Verified purchase*, a link to that order **only when the API answers its
 *   id** (it does not for an order outside the operator's reach), and the last check;
 * - confirmed by the shop an imported review came from: *Verified by the previous shop*;
 * - not confirmed: an imported review is *Not verified*; a storefront review is *Not confirmed*, or *No
 *   longer confirmed* when it lost the mark, and the date of the last check — no reason and no order.
 *
 * `compact` is the list's cell: the label alone.
 */
export function VerificationFact({
  review,
  compact = false,
}: {
  readonly review: Pick<ProductReviewAdminRow, 'verification' | 'verifiedOrderId' | 'verifiedCheckedAt' | 'verificationLost' | 'source'>;
  readonly compact?: boolean;
}): ReactNode {
  const t = useTranslation('product_reviews');
  const { language } = useTranslationContext();
  const label =
    review.verification === 'none' && review.source === 'storefront'
      ? t(review.verificationLost ? 'verification.noLongerConfirmed' : 'verification.notConfirmed')
      : verificationLabels.label(t, review.verification);
  if (compact) return <span>{label}</span>;
  const checked =
    review.verifiedCheckedAt !== null && review.source === 'storefront' ? (
      <span className="block text-xs text-muted-foreground">
        {t('verification.lastChecked', { date: formatDateTime(review.verifiedCheckedAt, language) })}
      </span>
    ) : null;
  return (
    <span className="block">
      <span>{label}</span>
      {review.verification === 'order' && review.verifiedOrderId !== null ? (
        <Link className="ml-2 underline underline-offset-2" to={`/orders/${review.verifiedOrderId}`}>
          {t('verification.openOrder')}
        </Link>
      ) : null}
      {checked}
    </span>
  );
}
