import type { ReactNode } from 'react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { ReviewList } from '../components/ReviewList.js';

/**
 * `product_reviews`' tab on the customer detail, `product_reviews.reviews` (FR-026): the reviews the
 * customer's account wrote, in every status, with the queue's actions. It joins no save session: each
 * action is its own write, at once, and the list's heading says so.
 */
export function CustomerReviewsTab({ customerId }: AdminZoneProps<'customer.detail.tabs'>): ReactNode {
  const t = useTranslation('product_reviews');
  return (
    <div className="space-y-4" data-testid="customer-reviews-tab">
      <ReviewList
        layout="tab"
        scope={{ customerAccountId: customerId }}
        initialStatus="all"
        statusTabs
        title={t('tab.customerHeading')}
        empty={{ title: t('list.empty.title'), description: t('list.empty.description') }}
      />
    </div>
  );
}

/** The default export the zone declaration's dynamic-import factory resolves. */
export default CustomerReviewsTab;
