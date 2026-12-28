import type { PermissionReadPort } from '@endora-commerce/contracts';
import { QUOTE_REQUESTS_READ_PERMISSIONS } from './owner-read-permissions.js';

/**
 * `specs/209-quote-led-crm/` research R-13 — an active quote's Opportunity is shown on its quote's
 * page, so a link to it leads there; `mayOpen` says whether the person it is for may open quotes
 * (`rfqs:read` or `rfqs:handle`). Without it the place shows the number as plain text, with no link (A-4).
 */
export interface OpportunityQuoteTarget {
  quoteRequestId: string;
  mayOpen: boolean;
}

/**
 * The quote each of `opportunityIds` belongs to, for an **active quote's Opportunity** only
 * (`QuoteLedGuard` over a fresh EntityManager); empty with the mode off.
 */
export type ActiveQuotesOf = (opportunityIds: readonly string[]) => Promise<Map<string, { id: string; businessId: string }>>;

/** Where a link to an Opportunity should lead, for one administrator; `null` — the CRM's own page, as today. */
export type OpportunityLinkTargetOf = (opportunityId: string, adminUserId: string) => Promise<OpportunityQuoteTarget | null>;

/** Whether one administrator may open quotes (`rfqs:read`, `rfqs:handle`, or `*`) — asked of `admin_roles`' port. */
export type MayOpenQuotes = (adminUserId: string) => Promise<boolean>;

export function createMayOpenQuotes(permissions: Pick<PermissionReadPort, 'listPermissions'>): MayOpenQuotes {
  return async (adminUserId) => {
    const held = await permissions.listPermissions(adminUserId);
    return held.includes('*') || QUOTE_REQUESTS_READ_PERMISSIONS.some((code) => held.includes(code));
  };
}

/**
 * The one resolver behind the bell and the reminder e-mail: both are built for a **recipient**,
 * so the permission asked is the recipient's, never the acting session's.
 */
export function createOpportunityLinkTargets(deps: {
  activeQuotes: ActiveQuotesOf;
  /** `admin_roles`' port — lazy, never captured. */
  permissions: Pick<PermissionReadPort, 'listPermissions'>;
  /** Whether `quote_requests` shows the quote to that administrator (`specs/222-quote-request-visibility/`). */
  quoteVisibleTo: (adminUserId: string, quoteRequestId: string) => Promise<boolean>;
}): OpportunityLinkTargetOf {
  const mayOpen = createMayOpenQuotes(deps.permissions);
  return async (opportunityId, adminUserId) => {
    const quote = (await deps.activeQuotes([opportunityId])).get(opportunityId);
    // A quote hidden from the recipient is not named: their link leads to the Opportunity itself.
    if (!quote || !(await deps.quoteVisibleTo(adminUserId, quote.id))) return null;
    return { quoteRequestId: quote.id, mayOpen: await mayOpen(adminUserId) };
  };
}
