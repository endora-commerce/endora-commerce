import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useModulePresence } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { useOpportunityAddress } from '../lib/use-opportunity-address.js';
import { QUOTE_LED_NOTICE, quotesBoardAddress } from '../lib/opportunity-address.js';

// One chunk per view: the list does not download the board's drag-and-drop.
const OpportunitiesList = lazy(() => import('./OpportunitiesList.js'));
const OpportunityBoardPage = lazy(() => import('./OpportunityBoardPage.js'));

/**
 * `/crm/opportunities` — the one Opportunities page (issue #1558, UX audit
 * WORK-07, owner decision DEC-13): the list, or at `?view=board` the board,
 * switched by the *List | Board* toggle in the header as Tasks is (Jakob's
 * Law), with one sidebar row for both (Hick's Law). The two views share the
 * address, and with it the filters they have in common.
 */
export function OpportunitiesPage(): ReactNode {
  const t = useTranslation('crm');
  const { view } = useOpportunityAddress();
  const { search } = useLocation();
  const quoteLed = useModulePresence().surfaceFlag('crm.quote_led_mode') === true;
  // `specs/203-quote-led-crm/` FR-032, Q3 — the list is withdrawn in quote-led mode: both views
  // of this page lead to the Quotes board.
  if (quoteLed) {
    return <Navigate replace to={quotesBoardAddress(search)} state={{ [QUOTE_LED_NOTICE]: 'list' }} />;
  }
  return (
    <Suspense
      fallback={
        <p role="status" className="text-sm text-muted-foreground">
          {t('opportunity.list.loading')}
        </p>
      }
    >
      {view === 'board' ? <OpportunityBoardPage /> : <OpportunitiesList />}
    </Suspense>
  );
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default OpportunitiesPage;
