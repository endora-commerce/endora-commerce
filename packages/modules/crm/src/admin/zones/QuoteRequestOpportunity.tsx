import type { ReactNode } from 'react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { useModulePresence } from '@endora-commerce/admin-kit/lib';
import { crmApi } from '../api.js';
import { LinkedOpportunityPanel } from '../components/LinkedOpportunityPanel.js';
import { QuoteLedOpportunityPanel } from '../components/QuoteLedOpportunityPanel.js';
import { useQuotePairingScope } from './quote-pairing.js';

/**
 * CRM's contribution to `quote_request.detail.sidebar`: the Opportunity a Quote
 * Request belongs to, on the request's own screen. A thin wrapper — the panel
 * is the component the Order screen has; this file says the document is a
 * Quote Request and how a Quote Request's Organization is read.
 *
 * `specs/209-quote-led-crm/` T063 — in quote-led mode the quote has its own Opportunity, shown
 * by `QuoteLedOpportunityPanel` (no link, create or open). With the mode off the panel is the
 * one it always was. The flag is a display rule: the server refuses a link in the mode anyway.
 */
export type QuoteRequestOpportunityProps = AdminZoneProps<'quote_request.detail.sidebar'>;

const loadOrganizationId = (quoteRequestId: string): Promise<string | null> =>
  crmApi.quoteRequestOrganizationId(quoteRequestId);

export function QuoteRequestOpportunity({ quoteRequestId, quoteRequestVersion }: QuoteRequestOpportunityProps): ReactNode {
  const quoteLed = useModulePresence().surfaceFlag('crm.quote_led_mode') === true;
  // The quote page's shared pairing answers belong to this reader and these flags.
  useQuotePairingScope();
  const classic = (
    <LinkedOpportunityPanel
      documentKind="quote_request"
      documentId={quoteRequestId}
      loadOrganizationId={loadOrganizationId}
    />
  );
  if (quoteLed) {
    return (
      <QuoteLedOpportunityPanel
        quoteRequestId={quoteRequestId}
        quoteRequestVersion={quoteRequestVersion}
        classic={classic}
      />
    );
  }
  return classic;
}

/** The default export the zone declaration's dynamic-import factory resolves. */
export default QuoteRequestOpportunity;
