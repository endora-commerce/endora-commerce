import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { ProductReviewAdminRow } from '@endora-commerce/contracts';
import { formatDateTime } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { verificationLabels } from '../lib/labels.js';
import { useRecordLinks } from '../lib/use-record-links.js';

function notConfirmedKey(lost: boolean, standalone: boolean): string {
  if (standalone) return lost ? 'verification.purchaseNoLongerConfirmed' : 'verification.purchaseNotConfirmed';
  return lost ? 'verification.noLongerConfirmed' : 'verification.notConfirmed';
}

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
 * The order's link also needs the permission of the order screen. `compact` is the list's cell: the
 * label alone. `standalone` says what is not confirmed, where no heading or column does.
 */
export function VerificationFact({
  review,
  compact = false,
  standalone = false,
}: {
  readonly review: Pick<ProductReviewAdminRow, 'verification' | 'verifiedOrderId' | 'verifiedCheckedAt' | 'verificationLost' | 'source'>;
  readonly compact?: boolean;
  readonly standalone?: boolean;
}): ReactNode {
  const t = useTranslation('product_reviews');
  const { language } = useTranslationContext();
  const links = useRecordLinks();
  const label =
    review.verification === 'none' && review.source === 'storefront'
      ? t(notConfirmedKey(review.verificationLost, standalone))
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
      {review.verification === 'order' && review.verifiedOrderId !== null && links.order ? (
        <Link className="ml-2 underline underline-offset-2" to={`/orders/${review.verifiedOrderId}`}>
          {t('verification.openOrder')}
        </Link>
      ) : null}
      {checked}
    </span>
  );
}
