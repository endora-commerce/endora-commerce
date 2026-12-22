import type { ReactNode } from 'react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { ProjectPanel } from './ProjectPanel.js';

/**
 * `projects`' contribution to `quote_request.detail.sidebar`: the Project the record is in (User
 * Story 6). `specs/219-quote-base-document/` (research R-10) — the host passes the base quote's id
 * only when the reader may read it, and the panel then says when this quote is not in the base's
 * Project.
 */
export function QuoteRequestProjectPanel({ quoteRequestId, baseQuoteRequestId }: AdminZoneProps<'quote_request.detail.sidebar'>): ReactNode {
  return <ProjectPanel kind="quote_request" recordId={quoteRequestId} {...(baseQuoteRequestId ? { baseRecordId: baseQuoteRequestId } : {})} />;
}

/** The default export the zone declaration's dynamic-import factory resolves. */
export default QuoteRequestProjectPanel;
