import type { ReactNode } from 'react';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { ReviewList } from '../components/ReviewList.js';

/**
 * The reviews with an open abuse report, `/product-reviews/reported` (contracts/admin-surfaces.md §2):
 * every status, the most reported first. Who reported is never shown; the drawer counts the reports by
 * reason and offers to dismiss them.
 */
export function ReportedReviewsPage(): ReactNode {
  const t = useTranslation('product_reviews');
  return (
    <ReviewList
      layout="page"
      scope={{ reported: true }}
      initialStatus="all"
      statusTabs={false}
      initialSort="reports_desc"
      title={t('reported.title')}
      description={t('reported.page.description')}
      empty={{ title: t('list.empty.reported.title'), description: t('list.empty.reported.description') }}
    />
  );
}

/** The registry reads a route component's default export (feature 091, FR-013). */
export default ReportedReviewsPage;
