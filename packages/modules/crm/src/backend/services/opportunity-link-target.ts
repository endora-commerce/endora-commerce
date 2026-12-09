import type { PermissionReadPort } from '@endora-commerce/contracts';
import { QUOTE_REQUESTS_READ_PERMISSION } from './owner-read-permissions.js';

/**
 * `specs/203-quote-led-crm/` research R-13 — an active quote's Opportunity is shown on its quote's
 * page, so a link to it leads there; `mayOpen` says whether the person it is for may open quotes
 * (`rfqs:handle`). Without it the place shows the number as plain text, with no link (A-4).
 */
export interface OpportunityQuoteTarget {
  quoteRequestId: string;
  mayOpen: boolean;
}

/**
 * The quote each of `opportunityIds` belongs to, for an **active quote's Opportunity** only
 * (`QuoteLedGuard.activeQuotesOf` over a fresh EntityManager); empty with the mode off.
 */
export type ActiveQuotesOf = (opportunityIds: readonly string[]) => Promise<Map<string, { id: string; businessId: string }>>;

/** Where a link to an Opportunity should lead, for one administrator; `null` — the CRM's own page, as today. */
export type OpportunityLinkTargetOf = (opportunityId: string, adminUserId: string) => Promise<OpportunityQuoteTarget | null>;

/**
 * The one resolver behind the bell and the reminder e-mail: both are built for a **recipient**,
 * so the permission asked is the recipient's, never the acting session's.
 */
export function createOpportunityLinkTargets(deps: {
  activeQuotes: ActiveQuotesOf;
  /** `admin_roles`' port — lazy, never captured. */
  permissions: Pick<PermissionReadPort, 'listPermissions'>;
}): OpportunityLinkTargetOf {
  return async (opportunityId, adminUserId) => {
    const quote = (await deps.activeQuotes([opportunityId])).get(opportunityId);
    if (!quote) return null;
    const held = await deps.permissions.listPermissions(adminUserId);
    return { quoteRequestId: quote.id, mayOpen: held.includes('*') || held.includes(QUOTE_REQUESTS_READ_PERMISSION) };
  };
}
