import { Suspense, useEffect, useState, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { Button } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { crmApi, type OrderStatusOption } from '../api.js';
import { OPPORTUNITY_TABS, type OpportunityTabProps } from '../pages/opportunity-detail/tabs.js';
import { useQuoteOpportunity } from './use-quote-opportunity.js';

/**
 * `specs/203-quote-led-crm/` T061, FR-020 – FR-026 (contracts/admin-surfaces.md §5) — the quote's
 * own Opportunity, worked on the quote's page: its Events, Notes, Internal messages, Attachments
 * and Sales history, each a tab of the quote's record (`quote_request.detail.tabs`).
 *
 * Each tab is the Opportunity page's own tab component, handed the same props, so what can be
 * done here is what can be done there: writes go through CRM's routes, which decide them
 * (`crm:write` adds; without it the tab reads). The tab is drawn only once the quote is known to
 * have an Opportunity (`quote-pairing.ts`, RT16); the panel still says so if that changed since.
 */
type QuoteTabProps = AdminZoneProps<'quote_request.detail.tabs'>;

function tabComponent(id: string): LazyExoticComponent<ComponentType<OpportunityTabProps>> {
  const tab = OPPORTUNITY_TABS.find((candidate) => candidate.id === id);
  if (tab === undefined) throw new Error(`[crm] the Opportunity has no tab '${id}' to draw on the quote page`);
  return tab.component;
}

function QuoteRequestCrmTab({ quoteRequestId, tabId }: QuoteTabProps & { tabId: string }): ReactNode {
  const t = useTranslation('crm');
  const tCore = useTranslation('core');
  const { state, reload, accept } = useQuoteOpportunity(quoteRequestId);
  const orderStatuses = useOrderStatuses();
  const Tab = tabComponent(tabId);
  const loading = (
    <p role="status" className="text-sm text-muted-foreground">
      {tCore('common.state.loading')}
    </p>
  );

  if (state.phase === 'loading') return loading;
  if (state.phase === 'none') {
    return <p className="text-sm text-muted-foreground">{t('quoteTabs.none')}</p>;
  }
  if (state.phase === 'failed') {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-destructive">
          {t('quoteTabs.error')}
        </p>
        <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" onClick={(): void => void reload()}>
          {t('quoteTabs.retry')}
        </Button>
      </div>
    );
  }
  return (
    <Suspense fallback={loading}>
      <Tab opportunity={state.opportunity} onChange={accept} reload={reload} orderStatuses={orderStatuses} host="quote" />
    </Suspense>
  );
}

/**
 * Order status names are `orders`' and need `orders:read`; without them the codes are shown, as
 * on the Opportunity's own page.
 */
function useOrderStatuses(): readonly OrderStatusOption[] {
  const [statuses, setStatuses] = useState<readonly OrderStatusOption[]>([]);
  useEffect(() => {
    let alive = true;
    crmApi
      .listOrderStatuses()
      .then((loaded) => {
        if (alive) setStatuses(loaded);
      })
      .catch(() => {
        if (alive) setStatuses([]);
      });
    return (): void => {
      alive = false;
    };
  }, []);
  return statuses;
}

export function QuoteRequestCrmEventsTab(props: QuoteTabProps): ReactNode {
  return <QuoteRequestCrmTab {...props} tabId="events" />;
}

export function QuoteRequestCrmNotesTab(props: QuoteTabProps): ReactNode {
  return <QuoteRequestCrmTab {...props} tabId="notes" />;
}

export function QuoteRequestCrmMessagesTab(props: QuoteTabProps): ReactNode {
  return <QuoteRequestCrmTab {...props} tabId="messages" />;
}

export function QuoteRequestCrmAttachmentsTab(props: QuoteTabProps): ReactNode {
  return <QuoteRequestCrmTab {...props} tabId="attachments" />;
}

export function QuoteRequestCrmHistoryTab(props: QuoteTabProps): ReactNode {
  return <QuoteRequestCrmTab {...props} tabId="history" />;
}
