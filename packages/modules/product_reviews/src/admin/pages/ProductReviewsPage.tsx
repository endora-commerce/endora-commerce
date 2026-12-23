import type { ReactNode } from 'react';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { ReviewList } from '../components/ReviewList.js';

/**
 * The moderation queue, `/product-reviews` (`specs/215-product-reviews/` User Story 2; FR-020 – FR-023):
 * opens on the *Pending* tab, oldest first. The bell's entry about a review waiting links here.
 */
export function ProductReviewsPage(): ReactNode {
  const t = useTranslation('product_reviews');
  return (
    <ReviewList
      layout="page"
      scope={{}}
      initialStatus="pending"
      statusTabs
      title={t('page.title')}
      empty={{ title: t('list.empty.title'), description: t('list.empty.description') }}
    />
  );
}

/** The registry reads a route component's default export (feature 091, FR-013). */
export default ProductReviewsPage;
