import {
  storefrontQuoteRequestNegotiationSchema,
  type CustomerQuoteRequestSection,
  type CustomerQuoteRequestSectionCounts,
  type QuoteRequestParties,
  type QuoteTaxRateStatus,
  type RelatedQuote,
} from '@endora-commerce/contracts';
import { apiGetAuthed, apiGetAuthedEnvelope, apiMutate } from './mutations';
import { apiGet, type RequestContext } from './client';

/**
 * Storefront Quote Requests bindings — feature 008 workflow.
 *
 * The backend exposes seven customer endpoints under
 * `/api/v1/quote-requests/*`:
 *   - GET   /                            list summaries
 *   - GET   /:id                         full detail (with optional comparison block)
 *   - POST  /                             create + submit (one-shot)
 *   - PATCH /:id                          customer-side draft edit
 *   - POST  /:id/accept-revision         accept a sales-rep revision
 *   - POST  /:id/reject-revision         reject a revision
 *   - POST  /:id/resubmit                clone into a new Pending RFQ
 */

export type RfqStatus =
  | 'Created from admin'
  | 'Pending'
  | 'Canceled'
  | 'Approved'
  | 'Completed'
  | 'Expired'
  /** `specs/219-quote-base-document/` (FR-050) — closed and final: a newer quote replaced it. */
  | 'Superseded';

/**
 * `specs/219-quote-base-document/` (customer-api.md §1) — another quote of the chain, only ever one
 * this user may open: its id, number (`businessId`) and status.
 */
export type { RelatedQuote };

export interface RfqItem {
  id: string;
  productId: string;
  productName: string;
  productSlug: string | null;
  variantId: string | null;
  variantLabel: string | null;
  /** Issue #3558 — the seller still has to set this line's variant; absent on an older backend. */
  needsVariant?: boolean;
  quantity: number;
  desiredUnitPrice: number | null;
  agreedUnitPrice: number | null;
  lineNote: string | null;
  /** Spec 208 — the representative's description; absent on an older backend. */
  lineDescription?: string | null;
  lineCurrency: string;
  discountPercent: number | null;
  /** VAT rate (fraction, e.g. 0.23) applied to this line's net price. */
  taxRate?: number;
  /** Feature 159 — the line's group (`itemGroups[].id`), `null` = ungrouped. */
  groupId?: string | null;
  /** Feature 159 — order within the line's section. */
  position?: number;
}

/** Feature 159 — a group of a quote's lines, as the customer reply carries it (non-empty ones only). */
export interface RfqItemGroup {
  id: string;
  name: string;
  position: number;
}

/** Spec 208 — a separator: a titled band before the `lineIndex`-th line of its group's section. */
export interface RfqSeparator {
  id: string;
  title: string;
  groupId: string | null;
  lineIndex: number;
  ordinal: number;
}

export interface RfqEvent {
  id: string;
  eventType: string;
  actorCustomerAccountId: string | null;
  actorRoleLabel: string | null;
  payload: Record<string, unknown>;
  revisionId: string | null;
  /**
   * `specs/219-quote-base-document/` (customer-api.md §2) — the quote this entry names, resolved for
   * this user: `null` when they may not open it, absent on an entry that names none.
   */
  relatedQuote?: RelatedQuote | null;
  createdAt: string;
}

export type RfqDiffEntry =
  | { kind: 'header_note'; before: string | null; after: string | null }
  | {
      kind: 'line_added';
      productId: string;
      productName: string;
      /** Feature 159 — present only for a product on several lines; `null` = ungrouped. */
      groupName?: string | null;
      quantity: number;
      agreedUnitPrice: number | null;
    }
  | { kind: 'line_removed'; productId: string; productName: string; groupName?: string | null }
  | {
      kind: 'line_quantity';
      productId: string;
      productName: string;
      groupName?: string | null;
      before: number;
      after: number;
    }
  | {
      kind: 'line_agreed_unit_price';
      productId: string;
      productName: string;
      groupName?: string | null;
      before: number | null;
      after: number | null;
    }
  /** Feature 159 — the arrangement of the lines changed; names nothing. */
  | { kind: 'grouping' };

export interface RfqComparison {
  diff: RfqDiffEntry[];
  lastSeenRevisionNumber: number;
  currentRevisionNumber: number;
}

export interface RfqDetail {
  id: string;
  businessId: string;
  organizationId: string;
  customerAccountId: string;
  status: RfqStatus;
  awaitingCustomerRevisionAcceptance: boolean;
  /** Issue #3558 — a line has `needsVariant`: the quote cannot be ordered until the seller sets it. */
  awaitingSeller?: boolean;
  currentRevisionNumber: number;
  lastCustomerSeenRevisionNumber: number;
  headerNote: string | null;
  cancellationReason: string | null;
  /** Feature 159 — the groups holding a line, in order; absent on an older backend. */
  itemGroups?: RfqItemGroup[];
  /** Spec 208 — the representative's separators among the lines; absent on an older backend. */
  separators?: RfqSeparator[];
  /** In display order. */
  items: RfqItem[];
  events: RfqEvent[];
  comparisonAgainstLastSeen: RfqComparison | null;
  submittedAt: string | null;
  approvedAt: string | null;
  canceledAt: string | null;
  completedAt: string | null;
  expiredAt: string | null;
  expiresAt: string | null;
  convertedOrderId: string | null;
  /** Flat VAT rate (fraction) applied to this quote's net prices. */
  taxRate?: number;
  /**
   * Issue #3166 — how to read the rate: `mixed` = each line's own, `unknown` = show no VAT (the
   * quote became an order whose rates cannot be read); absent on an older backend = one rate.
   */
  taxRateStatus?: QuoteTaxRateStatus;
  /** `specs/199-quote-request-parties/` (FR-023) — the document currency; absent on an older backend. */
  currency?: string;
  /**
   * `specs/199-quote-request-parties/` (FR-024) — the name of the store the quote is ordered in, for
   * the refused-conversion sentence; `null` = none or unnamed; absent on an older backend.
   */
  salesChannelName?: string | null;
  /**
   * `specs/199-quote-request-parties/` (FR-007) — branch, contact and, once fixed, payer; absent on
   * an older backend.
   */
  parties?: Pick<QuoteRequestParties, 'branch' | 'payer' | 'contact'>;
  /**
   * `specs/219-quote-base-document/` (FR-021 – FR-023) — the quote this one is based on and the
   * quotes based on it (newest first), each only when this user may open it; a quote they may not
   * open is absent and unannounced. Absent on an older backend.
   */
  baseQuote?: RelatedQuote | null;
  derivedQuotes?: RelatedQuote[];
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface RfqSummary {
  id: string;
  businessId: string;
  organizationId: string;
  customerAccountId: string;
  status: RfqStatus;
  awaitingCustomerRevisionAcceptance: boolean;
  lineCount: number;
  totalAtCustomerPrice: number | null;
  totalAtAgreedPrice: number | null;
  /** Flat VAT rate (fraction) applied to this quote's net totals. */
  taxRate?: number;
  taxRateStatus?: QuoteTaxRateStatus;
  currency: string;
  submittedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  originalRequester?: { customerAccountId: string; displayName: string | null };
}

export interface CreateRfqLine {
  productId: string;
  variantId?: string;
  quantity: number;
  desiredUnitPrice?: number;
  lineNote?: string;
}

/** `specs/225-quote-decline-reasons/` (FR-038, R-12) — the two sections of the account quote list. */
export type RfqSection = CustomerQuoteRequestSection;

export interface RfqSectionList {
  data: RfqSummary[];
  /** Absent on an older backend, which ignores the section and answers every quote. */
  counts?: CustomerQuoteRequestSectionCounts;
}

/**
 * One section of the caller's quote list, with how many quotes each section holds — one read, so
 * the rows and both counts come from the same visibility condition. In the shop's language, as
 * every authenticated read.
 */
export async function listRfqSection(
  sessionCookie: string,
  section: RfqSection,
  ctx: RequestContext = {},
): Promise<RfqSectionList> {
  return await apiGetAuthedEnvelope<RfqSectionList>({
    path: `/api/v1/quote-requests?section=${section}`,
    sessionCookie,
    ctx,
  });
}

export async function getRfqById(sessionCookie: string, id: string): Promise<RfqDetail> {
  return apiGetAuthed<RfqDetail>({
    path: `/api/v1/quote-requests/${id}`,
    sessionCookie,
  });
}

export async function createRfq(
  sessionCookie: string,
  body: { headerNote?: string; items: CreateRfqLine[] },
  /** The page's language and channel: the stored line names and variant labels are written in it. */
  ctx: RequestContext,
): Promise<RfqDetail> {
  const result = await apiMutate<RfqDetail>({
    method: 'POST',
    path: '/api/v1/quote-requests',
    body,
    sessionCookie,
    ctx,
  });
  return result.data!;
}

export async function patchRfqDraft(
  sessionCookie: string,
  id: string,
  body: { headerNote?: string | null; items?: CreateRfqLine[] },
  expectedVersion: number,
): Promise<RfqDetail> {
  const result = await apiMutate<RfqDetail>({
    method: 'PATCH',
    path: `/api/v1/quote-requests/${id}`,
    body,
    sessionCookie,
    headers: { 'if-match': `"${expectedVersion}"` },
  });
  return result.data!;
}

export async function acceptRevision(
  sessionCookie: string,
  id: string,
  expectedRevisionNumber: number,
): Promise<RfqDetail> {
  const result = await apiMutate<RfqDetail>({
    method: 'POST',
    path: `/api/v1/quote-requests/${id}/accept-revision`,
    body: { expectedRevisionNumber },
    sessionCookie,
  });
  return result.data!;
}

export async function rejectRevision(
  sessionCookie: string,
  id: string,
  expectedRevisionNumber: number,
  reason?: string,
): Promise<RfqDetail> {
  const body: Record<string, unknown> = { expectedRevisionNumber };
  if (reason) body.reason = reason;
  const result = await apiMutate<RfqDetail>({
    method: 'POST',
    path: `/api/v1/quote-requests/${id}/reject-revision`,
    body,
    sessionCookie,
  });
  return result.data!;
}

export async function resubmitRfq(
  sessionCookie: string,
  id: string,
  headerNote?: string,
): Promise<RfqDetail> {
  const body = headerNote ? { headerNote } : {};
  const result = await apiMutate<RfqDetail>({
    method: 'POST',
    path: `/api/v1/quote-requests/${id}/resubmit`,
    body,
    sessionCookie,
  });
  return result.data!;
}

export async function convertRfqToOrder(
  sessionCookie: string,
  id: string,
): Promise<{ cartId: string; checkoutUrl: string }> {
  const result = await apiMutate<{ cartId: string; checkoutUrl: string }>({
    method: 'POST',
    path: `/api/v1/quote-requests/${id}/convert-to-order`,
    body: {},
    sessionCookie,
  });
  return result.data!;
}

/**
 * Whether the signed-in buyer may propose prices on a quote request
 * (feature 146, FR-025) — the buyer's own effective value, nobody else's.
 *
 * Fetched per request with the session cookie and `cache: 'no-store'`
 * (`apiGetAuthed`); never through `unstable_cache` or any cache keyed without
 * the session, which would hand one buyer's lock to another (threat model T15).
 *
 * **Fails open**: no session, a failed read or an answer that does not parse
 * all return `true`, and the draft shows the input as it always has. This is a
 * display decision only — the API refuses a locked buyer's proposal in the
 * same request that would write it (FR-022), so the UI is never the guarantee.
 */
export async function getQuoteRequestNegotiation(sessionCookie: string | null): Promise<boolean> {
  if (!sessionCookie) return true;
  try {
    const data = await apiGetAuthed<unknown>({
      path: '/api/v1/quote-requests/price-negotiation',
      sessionCookie,
    });
    const parsed = storefrontQuoteRequestNegotiationSchema.safeParse(data);
    if (parsed.success) return parsed.data.priceProposalsAllowed;
    console.warn('[storefront] quote-request negotiation read returned an unexpected shape');
    return true;
  } catch (err) {
    // Fails open — the page shows the proposal input and the API still
    // enforces the lock — but never silently. The cookie is not logged.
    console.warn(
      '[storefront] quote-request negotiation read failed',
      err instanceof Error ? err.message : String(err),
    );
    return true;
  }
}

export async function getStorefrontQuoteRequestSettings(ctx: RequestContext = {}): Promise<{
  showAddToQuoteOnCard: boolean;
  showAddToQuoteOnPdp: boolean;
}> {
  try {
    const body = await apiGet<{ data: { showAddToQuoteOnCard: boolean; showAddToQuoteOnPdp: boolean } }>(
      '/api/v1/storefront/settings/quote-requests',
      ctx,
    );
    return body.data;
  } catch {
    return { showAddToQuoteOnCard: true, showAddToQuoteOnPdp: true };
  }
}
