import { lazy, Suspense, type ReactNode } from 'react';
import { useModulePresence } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Navigate, useLocation } from 'react-router-dom';
import { boardAddressRedirect } from '../lib/opportunity-address.js';

/**
 * `/crm/board` — the board's address before it became the *Board* view of the
 * Opportunities page (issue #1558, DEC-13). A bookmark, a link sent before, and
 * the command palette's *Opportunity board* (whose target may carry no query
 * string) land on `/crm/opportunities?view=board`, the filters they carried kept.
 */
const OpportunityBoardPage = lazy(() => import('./OpportunityBoardPage.js'));

export function OpportunityBoardRedirect(): ReactNode {
  const { search } = useLocation();
  const t = useTranslation('crm');
  const quoteLed = useModulePresence().surfaceFlag('crm.quote_led_mode') === true;
  // `specs/203-quote-led-crm/` FR-032 — in quote-led mode this is the *Quotes board*'s own
  // address, the one its sidebar row and palette action name: the board is drawn here.
  if (quoteLed) {
    return (
      <Suspense
        fallback={
          <p role="status" className="text-sm text-muted-foreground">
            {t('opportunity.list.loading')}
          </p>
        }
      >
        <OpportunityBoardPage />
      </Suspense>
    );
  }
  return <Navigate replace to={boardAddressRedirect(search)} />;
}

export default OpportunityBoardRedirect;
