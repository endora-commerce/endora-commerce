import type { EntityManager } from '@mikro-orm/postgresql';
import { isUuidShape, type RelatedQuote, type RfqStatus } from '@endora-commerce/contracts';
import type { QuoteRequest } from '../entities/quote-request.entity.js';

/**
 * `specs/213-quote-base-document/` (research R-05, FR-014, FR-020 – FR-023) — the one place that
 * turns a base-document link into something shown.
 *
 * It holds **no visibility rule of its own**. A reader answers which quotes it may open by its own
 * detail route's rule: an administrator through the batch form of `findVisibleForAdmin`
 * (`RfqAdminService.adminReader`), a customer through the batch form of `findVisibleForCustomer` in
 * the detail page's variant, unshared quotes excluded (`RfqService.customerReader`). A quote the
 * reader may not open is **silence** for a customer — no id, number, count or flag — and, for an
 * administrator, only a flag that a related quote exists (never a count, id or number).
 */
export interface QuoteReader {
  readonly audience: 'admin' | 'customer';
  /** The quotes among `ids` this reader may open, by the rule of its own detail route. One read. */
  visibleAmong(em: EntityManager, ids: readonly string[]): Promise<readonly QuoteRequest[]>;
}

export interface QuoteChain {
  readonly baseQuote: RelatedQuote | null;
  /** Administrators only: a base exists that the reader may not open. Always `false` for a customer. */
  readonly baseQuoteOutOfReach: boolean;
  /** Newest first, readable ones only. */
  readonly derivedQuotes: RelatedQuote[];
  /** Administrators only: at least one derived quote exists that the reader may not open. */
  readonly derivedQuotesOutOfReach: boolean;
}

export function toRelatedQuote(row: Pick<QuoteRequest, 'id' | 'businessId' | 'status'>): RelatedQuote {
  return { id: row.id, businessId: row.businessId, status: row.status as RfqStatus };
}

/** The readable quotes among `ids`, by id — malformed and unknown ids read as none. */
export async function readableQuotes(
  em: EntityManager,
  reader: QuoteReader,
  ids: readonly (string | null | undefined)[],
): Promise<Map<string, RelatedQuote>> {
  const rows = await readableRows(em, reader, ids);
  return new Map([...rows].map(([id, row]) => [id, toRelatedQuote(row)]));
}

async function readableRows(
  em: EntityManager,
  reader: QuoteReader,
  ids: readonly (string | null | undefined)[],
): Promise<Map<string, QuoteRequest>> {
  const wanted = [
    ...new Set(ids.filter((value): value is string => typeof value === 'string' && isUuidShape(value)).map((value) => value.toLowerCase())),
  ];
  if (wanted.length === 0) return new Map();
  const visible = await reader.visibleAmong(em, wanted);
  return new Map(visible.map((row) => [row.id, row]));
}

/** The event payload keys that name another quote of the chain. */
export const RELATED_QUOTE_PAYLOAD_KEYS = ['sourceRfqId', 'newRfqId', 'baseRfqId', 'supersededByRfqId'] as const;

/** Every quote id the payloads of `events` name under {@link RELATED_QUOTE_PAYLOAD_KEYS}. */
export function relatedQuoteIdsOf(events: ReadonlyArray<{ readonly payload: Record<string, unknown> }>): string[] {
  const ids: string[] = [];
  for (const event of events) {
    for (const key of RELATED_QUOTE_PAYLOAD_KEYS) {
      const value = event.payload?.[key];
      if (typeof value === 'string' && isUuidShape(value)) ids.push(value.toLowerCase());
    }
  }
  return ids;
}

/**
 * A stored payload with every related-quote key whose quote the reader may not open left out
 * (`specs/213-quote-base-document/` FR-014, FR-023, research R-04). Other keys are untouched.
 */
export function withReadableRelatedIds(
  payload: Record<string, unknown>,
  readable: ReadonlyMap<string, RelatedQuote>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(payload ?? {}) };
  for (const key of RELATED_QUOTE_PAYLOAD_KEYS) {
    if (!(key in out)) continue;
    const value = out[key];
    if (typeof value !== 'string' || !readable.has(value.toLowerCase())) delete out[key];
  }
  return out;
}

/**
 * The quote's direct base and its direct derived quotes, as `reader` may see them. Two reads
 * whatever the number of derived quotes: their ids by `quote_requests_base_idx`, then one batch
 * through the reader's rule. `also` adds ids to that same batch (an event payload's related
 * quotes), answered in `readable`.
 */
export async function readQuoteChain(
  em: EntityManager,
  reader: QuoteReader,
  rfq: Pick<QuoteRequest, 'id' | 'baseQuoteRequestId'>,
): Promise<QuoteChain> {
  const { readable: _readable, baseOrganizationId: _base, derivedRows: _rows, ...chain } = await readQuoteChainWith(em, reader, rfq, []);
  return chain;
}

/** {@link readQuoteChain}, with `also` answered in the same batch as `readable`. */
export async function readQuoteChainWith(
  em: EntityManager,
  reader: QuoteReader,
  rfq: Pick<QuoteRequest, 'id' | 'baseQuoteRequestId'>,
  also: readonly string[],
): Promise<
  QuoteChain & {
    readonly readable: ReadonlyMap<string, RelatedQuote>;
    readonly baseOrganizationId: string | null;
    /** The readable derived quotes' rows, newest first: who created each and when (the history's projected entry). */
    readonly derivedRows: readonly QuoteRequest[];
  }
> {
  // The ids of every derived quote, newest first, by `quote_requests_base_idx`. Read past the
  // caller's tenant filter on purpose: only so that an administrator can be told that one exists
  // out of reach. No row is shown from this read — each goes through the reader's own rule below.
  const derivedIds = (
    (await em
      .getConnection()
      .execute(
        `select "id" from "quote_requests" where "base_quote_request_id" = ? order by "created_at" desc, "id" desc`,
        [rfq.id],
      )) as Array<{ id: string }>
  ).map((row) => row.id);
  const baseId = rfq.baseQuoteRequestId ?? null;
  const rows = await readableRows(em, reader, [baseId, ...derivedIds, ...also]);
  const readable = new Map([...rows].map(([id, row]) => [id, toRelatedQuote(row)]));
  const admin = reader.audience === 'admin';
  const baseQuote = baseId === null ? null : (readable.get(baseId) ?? null);
  const derivedQuotes = derivedIds.flatMap((id) => {
    const seen = readable.get(id);
    return seen ? [seen] : [];
  });
  return {
    baseQuote,
    baseQuoteOutOfReach: admin && baseId !== null && baseQuote === null,
    derivedQuotes,
    derivedQuotesOutOfReach: admin && derivedQuotes.length < derivedIds.length,
    readable,
    baseOrganizationId: baseId === null ? null : (rows.get(baseId)?.organizationId ?? null),
    derivedRows: derivedIds.flatMap((id) => rows.get(id) ?? []),
  };
}
