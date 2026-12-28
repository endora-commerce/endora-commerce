import { useState, type ReactNode } from 'react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { ReviewList } from '../components/ReviewList.js';
import { ReviewSummaries } from '../components/ReviewSummaries.js';
import { useSalesChannelNames } from '../lib/use-sales-channels.js';

/**
 * `product_reviews`' tab on the product editor, `product_reviews.reviews` (FR-026, FR-028): the
 * product's ratings per writing channel — the rejected ones beside the approved — and its reviews in
 * every status, with the queue's actions. It joins no save session: each action is its own write, at
 * once, and the list's heading says so (`module-admin-surfaces.md`, *Record-tab hosts* item 7). It is the same
 * at every editor scope, so it reads the product and ignores the scope.
 */
export function ProductReviewsTab({ productId }: AdminZoneProps<'product.editor.tabs'>): ReactNode {
  const t = useTranslation('product_reviews');
  const channels = useSalesChannelNames();
  const [revision, setRevision] = useState(0);
  return (
    <div className="space-y-6" data-testid="product-reviews-tab">
      <ReviewSummaries productId={productId} channelName={channels.nameOf} revision={revision} />
      <ReviewList
        layout="tab"
        scope={{ productId }}
        initialStatus="all"
        statusTabs
        title={t('tab.productHeading')}
        empty={{ title: t('list.empty.title'), description: t('list.empty.description') }}
        onChanged={(): void => setRevision((current) => current + 1)}
      />
    </div>
  );
}

/** The default export the zone declaration's dynamic-import factory resolves. */
export default ProductReviewsTab;
