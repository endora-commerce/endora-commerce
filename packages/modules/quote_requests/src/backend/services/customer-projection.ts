import type { RelatedQuote } from '@endora-commerce/contracts';

/**
 * Feature 146 — the customer allow-list (threat model T7): the keys of a quote
 * request's items, events, event payloads and revision diffs that a customer
 * reply may carry. Anything not listed here is admin-only and is dropped from
 * a customer reply.
 */

/** The item keys a customer reply carries. Admin-only keys are not listed. */
export const CUSTOMER_ITEM_KEYS = [
  'id',
  'productId',
  'productName',
  'productSlug',
  'variantId',
  'variantLabel',
  // Issue #3558 — the line waits for the seller to set its variant.
  'needsVariant',
  'quantity',
  'desiredUnitPrice',
  'agreedUnitPrice',
  'lineNote',
  // Spec 208 (FR-001, FR-008) — the representative's description of the line.
  'lineDescription',
  'lineCurrency',
  'discountPercent',
  'taxRate',
  'packagingUnitName',
  'packagingUnitBaseQuantity',
  // Feature 155 — the catalogue unit the line resolved to (analyze F14).
  'packagingUnitId',
  // Feature 159 — the line's group (one of the reply's non-empty `itemGroups`)
  // and its order within its section.
  'groupId',
  'position',
] as const;

/** The event keys a customer reply carries; `payload` is filtered on its own. */
export const CUSTOMER_EVENT_KEYS = [
  'id',
  'eventType',
  'actorCustomerAccountId',
  'actorRoleLabel',
  'payload',
  'revisionId',
  'createdAt',
] as const;

/**
 * The payload keys this module writes and a customer may read — the event
 * kind, counts, reasons, notes, the related request and order, and the
 * customer-facing revision diff.
 */
export const CUSTOMER_PAYLOAD_KEYS = new Set([
  'type',
  'itemCount',
  'diff',
  'note',
  'approvedBy',
  'canceledBy',
  'reason',
  'sourceRfqId',
  'newRfqId',
  'revisionNumber',
  'orderId',
  'expiryDaysAtTime',
  // Issue #3558 — the line whose variant the seller set.
  'productName',
  // Feature 146 (research R7) — a revision's validity change. The customer
  // already reads `expiresAt`; the before/after pair widens nothing.
  'validity',
]);

/**
 * Event types a customer reply leaves out entirely. Feature 153 (owner answer
 * Q4): a `pdf-sent` event names the addresses a representative e-mailed the
 * quote PDF to — possibly someone other than the requester — and is the
 * administrators' record of the send, shown on the admin History only.
 */
export const ADMIN_ONLY_EVENT_TYPES: ReadonlySet<string> = new Set([
  'pdf-sent',
  'custom-field-carry-skipped',
  // `specs/199-quote-request-parties/` data-model §2 (hole 5) — a payer filled once is the
  // operators' record; the customer never sees it.
  'parties-filled',
]);

/**
 * `specs/199-quote-request-parties/` data-model §2 (hole 5, FR-009a) — a party change a customer
 * reads: only one that changed the contact, shown as "contact person changed". The ids it names
 * never leave (`CUSTOMER_PAYLOAD_KEYS` lists none of `contact`, `branch`, `payer`).
 */
function customerSeesPartyChange(event: { readonly eventType: string; readonly payload?: unknown }): boolean {
  if (event.eventType !== 'parties-changed') return true;
  const payload = event.payload;
  return payload !== null && typeof payload === 'object' && (payload as Record<string, unknown>)['contact'] !== undefined;
}

/**
 * The stored events a customer may see, in their stored order.
 *
 * `specs/192-quote-request-draft-share/` (FR-012, research R-14) — for a quote
 * an operator shared (`sharedAt` set), the customer's history starts at the
 * `shared` event: the creation, the automatic note and every edit made while
 * the quote was unshared are the operators' alone. A party change shows only as
 * a contact change (`specs/199-quote-request-parties/`, hole 5). The cut is by position, not
 * by comparing timestamps, which two statements write. A shared quote without
 * its `shared` event shows nothing from before it — none can be told apart.
 */
export function customerEventsOf<T extends { readonly eventType: string; readonly payload?: unknown }>(
  events: readonly T[],
  sharedAt: Date | null = null,
): T[] {
  const from = sharedAt === null ? 0 : events.findIndex((event) => event.eventType === 'shared');
  const visible = from < 0 ? [] : events.slice(from);
  return visible.filter((event) => !ADMIN_ONLY_EVENT_TYPES.has(event.eventType) && customerSeesPartyChange(event));
}

/**
 * The keys of one `payload.diff` entry (`RfqDiffEntry`). `groupName` (feature
 * 159, research N-32) names the group of a product on several lines — a group
 * the customer was shown on that revision.
 */
export const CUSTOMER_DIFF_KEYS = new Set([
  'kind',
  'productId',
  'productName',
  'groupName',
  'quantity',
  'agreedUnitPrice',
  'before',
  'after',
]);

export function pickKeys<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const key of keys) out[key] = source[key];
  return out;
}

export function pickAllowed(source: Record<string, unknown>, allowed: ReadonlySet<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (allowed.has(key)) out[key] = value;
  }
  return out;
}

/**
 * A stored event payload as a customer may read it. `specs/219-quote-base-document/` (FR-023,
 * research R-04): `sourceRfqId` and `newRfqId` are kept only when this customer may open the quote
 * they name (`readable`, from `base-quote-chain.ts`); `baseRfqId` and `supersededByRfqId` are never
 * on the allow-list.
 */
export function customerEventPayload(
  payload: Record<string, unknown>,
  readable: ReadonlyMap<string, unknown>,
): Record<string, unknown> {
  const out = pickAllowed(payload ?? {}, CUSTOMER_PAYLOAD_KEYS);
  for (const key of ['sourceRfqId', 'newRfqId'] as const) {
    if (!(key in out)) continue;
    const value = out[key];
    if (typeof value !== 'string' || !readable.has(value.toLowerCase())) delete out[key];
  }
  if (Array.isArray(out['diff'])) {
    out['diff'] = (out['diff'] as unknown[]).map((entry) =>
      entry !== null && typeof entry === 'object'
        ? pickAllowed(entry as Record<string, unknown>, CUSTOMER_DIFF_KEYS)
        : entry,
    );
  }
  return out;
}

/** `specs/219-quote-base-document/` — the chain as this customer may see it (`base-quote-chain.ts`). */
export interface CustomerChainInput {
  /** The quote this one is based on, when this customer may open it. */
  readonly base: RelatedQuote | null;
  /** The derived quotes this customer may open (shared ones only), each with when it became visible. */
  readonly derived: ReadonlyArray<{ readonly quote: RelatedQuote; readonly visibleAt: Date }>;
  /** Every related quote this customer may open, by id. */
  readonly readable: ReadonlyMap<string, unknown>;
  /** When this quote's own history starts for the customer: its share, else its creation. */
  readonly firstVisibleAt: Date;
}

interface CustomerReplyEvent {
  readonly id: string;
  readonly eventType: string;
  readonly createdAt: string;
  readonly payload: Record<string, unknown>;
}

/**
 * `specs/219-quote-base-document/` T013 (FR-021, FR-022, FR-058, customer-api.md §2) — the
 * customer's history with the chain: `events` are the reply's events (already filtered), each with
 * its stored payload.
 *
 * - The first entry the customer sees names the base quote (`relatedQuote`), when readable.
 * - A `superseded` entry names the quote that closed it when readable, and `null` otherwise: it
 *   still says the quote was replaced.
 * - Each readable derived quote adds a projected `derived-quote-created` entry, dated at the later
 *   of its own visible moment and this quote's first visible one — unless this quote's closure
 *   names the same derived quote, which already says it.
 */
export function customerChainEvents<E extends CustomerReplyEvent>(
  events: ReadonlyArray<{ readonly reply: E; readonly stored: Record<string, unknown> }>,
  chain: CustomerChainInput,
): Array<E & { relatedQuote?: RelatedQuote | null }> {
  const closedBy = new Set<string>();
  const out: Array<E & { relatedQuote?: RelatedQuote | null }> = events.map(({ reply, stored }, index) => {
    if (reply.eventType === 'superseded') {
      const by = typeof stored['supersededByRfqId'] === 'string' ? stored['supersededByRfqId'].toLowerCase() : null;
      if (by !== null) closedBy.add(by);
      const seen = by === null ? undefined : chain.readable.get(by);
      return { ...reply, relatedQuote: seen ? (seen as RelatedQuote) : null };
    }
    if (index === 0 && chain.base !== null) return { ...reply, relatedQuote: chain.base };
    return reply;
  });
  const projected = chain.derived
    .filter((derived) => !closedBy.has(derived.quote.id))
    .map(
      (derived) =>
        ({
          id: derived.quote.id,
          eventType: 'derived-quote-created',
          actorCustomerAccountId: null,
          actorRoleLabel: null,
          payload: { type: 'derived-quote-created' },
          revisionId: null,
          createdAt: new Date(Math.max(derived.visibleAt.getTime(), chain.firstVisibleAt.getTime())).toISOString(),
          relatedQuote: derived.quote,
        }) as unknown as E & { relatedQuote: RelatedQuote },
    );
  if (projected.length === 0) return out;
  return [...out.map((event, index) => ({ event, index })), ...projected.map((event, index) => ({ event, index: out.length + index }))]
    .sort((a, b) => Date.parse(a.event.createdAt) - Date.parse(b.event.createdAt) || a.index - b.index)
    .map(({ event }) => event);
}
