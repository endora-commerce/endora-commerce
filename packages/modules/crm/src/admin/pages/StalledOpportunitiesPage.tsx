import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useModulePresence } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { QUOTE_LED_NOTICE, quotesBoardAddress } from '../lib/opportunity-address.js';

const OpportunitiesList = lazy(() => import('./OpportunitiesList.js'));

/**
 * `/crm/opportunities/stalled` (`specs/224-crm-stalled-opportunities/` FR-034) — the
 * Opportunities list with *Stalled only* fixed on, under its own heading, the palette's target.
 * In quote-led mode the list is withdrawn (`specs/209-quote-led-crm/` FR-032): the address leads
 * to the Quotes board with *Stalled only* on, as the Opportunities page does (OQ-9).
 */
export function StalledOpportunitiesPage(): ReactNode {
  const t = useTranslation('crm');
  const { search } = useLocation();
  const quoteLed = useModulePresence().surfaceFlag('crm.quote_led_mode') === true;
  if (quoteLed) {
    const params = new URLSearchParams(search);
    params.set('stalled', 'true');
    return <Navigate replace to={quotesBoardAddress(params.toString())} state={{ [QUOTE_LED_NOTICE]: 'list' }} />;
  }
  return (
    <Suspense
      fallback={
        <p role="status" className="text-sm text-muted-foreground">
          {t('opportunity.list.loading')}
        </p>
      }
    >
      <OpportunitiesList stalledOnly />
    </Suspense>
  );
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default StalledOpportunitiesPage;
