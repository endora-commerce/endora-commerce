import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PRICE_BOOK_MAX_RESOLVE_LINES, unitPriceHalfUp } from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { useRfqNumberFormat } from './number-format.js';
import { referenceDifference, type ReferenceAmount } from './reference-difference.js';

/**
 * Feature 146 — the reference-price plumbing of the admin quote request detail
 * (FR-002 – FR-007): which reference a line shows, the probe that asks for the
 * customer's current price, and the two cells Overview and Modify render.
 * `reference-difference.ts` holds the arithmetic; this file holds the view.
 */

/** The fields of an admin quote request line this view reads. */
export interface ReferenceLine {
  id: string;
  desiredUnitPrice: number | null;
  /**
   * The reference unit price stored when the line was created ("price at
   * request"); `null` = none stored, so the screen asks for the customer's
   * current price instead (FR-006).
   */
  referencePrice?: { amount: number; currency: string; capturedAt: string } | null;
  /** The customer's proposal, surviving admin revisions (FR-002). */
  customerProposedUnitPrice?: number | null;
}

/** Whose price the probe asks for, and on which channel (`null` = system default). */
export interface ProbeBuyer {
  customerAccountId: string;
  salesChannelId?: string | null;
}

/**
 * Issue #3742 — a buyer of {@link resolveCustomerPriceChunk}: the customer account, and also
 * the Organization it is asked for, which the *New quote* page names (the endpoint then checks
 * that the account is a member of it). The quote detail page names the account alone.
 */
export interface CustomerPriceBuyer extends ProbeBuyer {
  organizationId?: string | null;
}

/**
 * A line's reference price as the screen shows it (feature 146, FR-002,
 * FR-006): the one stored at request; else the customer's current price, asked
 * for on read; else none. `pending` while the current price is being asked for.
 */
export type ReferenceView =
  | { kind: 'atRequest'; price: ReferenceAmount }
  | { kind: 'current'; price: ReferenceAmount }
  | { kind: 'none' }
  | { kind: 'pending' };

/** Current prices by line id: `null` = the probe answered no price, or failed. */
export type CurrentPrices = Record<string, ReferenceAmount | null>;

export function referenceViewOf(item: ReferenceLine, currentPrices: CurrentPrices): ReferenceView {
  if (item.referencePrice) {
    return {
      kind: 'atRequest',
      price: { amount: item.referencePrice.amount, currency: item.referencePrice.currency },
    };
  }
  if (!(item.id in currentPrices)) return { kind: 'pending' };
  const price = currentPrices[item.id] ?? null;
  return price ? { kind: 'current', price } : { kind: 'none' };
}

export function referencePriceOf(view: ReferenceView): ReferenceAmount | null {
  return view.kind === 'atRequest' || view.kind === 'current' ? view.price : null;
}

/** The customer's proposal for a line; older replies carry only `desiredUnitPrice`. */
export function proposalOf(item: ReferenceLine): number | null {
  return item.customerProposedUnitPrice !== undefined
    ? item.customerProposedUnitPrice
    : item.desiredUnitPrice;
}

/** One line the customer-price helper asks about, under a key unique among the lines asked. */
export interface CustomerPriceLine {
  key: string;
  productId: string;
  variantId?: string | null;
  quantity: number;
}

/** The answers of one chunk, by line key: `null` = no price, or the chunk failed. */
export type CustomerPriceAnswers = ReadonlyMap<string, ReferenceAmount | null>;

/** A resolved price as the endpoint sends it: the resolver's decimal, unrounded. */
export interface ResolvedCustomerPrice {
  amount: string;
  currency: string;
}

/** How many chunk calls one ask keeps in flight at once (issue #943). */
export const CUSTOMER_PRICE_CHUNKS_IN_FLIGHT = 2;

/**
 * The price the request's customer would pay today for each of `lines`, on the channel the
 * request was raised on (FR-006, FR-007) — through the admin price explanation
 * (`POST /api/v1/admin/price-books/resolve`), which answers only about organizations the caller
 * may see. Read by the Overview's reference column and by the Modify tab's agreed-price prefill.
 *
 * Issue #943 — **batched**: the lines go in chunks of at most
 * {@link PRICE_BOOK_MAX_RESOLVE_LINES}, {@link CUSTOMER_PRICE_CHUNKS_IN_FLIGHT} at a time, and
 * `onChunk` is called once per chunk with every line of it, so a screen updates once per chunk
 * rather than once per line. A 1,000-line quote is five calls where it was a thousand.
 *
 * An answer is matched to its line by **key**, never by its position in the reply: a line the
 * reply leaves out, or answers with no price, is `null`. **Any** failure of a chunk — a 403 for a
 * caller without `price_lists:read` (FR-031, advisory), a 404 or 400 for an out-of-scope or
 * mismatched buyer, a 5xx, a dropped connection — answers `null` for that chunk's lines alone, so
 * they show "no price" and every other line its own (L2). Once `signal` aborts, nothing more is
 * asked and no chunk is reported.
 */
export async function resolveCustomerPrices(
  buyer: ProbeBuyer,
  lines: readonly CustomerPriceLine[],
  onChunk: (answers: CustomerPriceAnswers) => void,
  signal?: AbortSignal,
): Promise<void> {
  const chunks: CustomerPriceLine[][] = [];
  for (let start = 0; start < lines.length; start += PRICE_BOOK_MAX_RESOLVE_LINES) {
    chunks.push(lines.slice(start, start + PRICE_BOOK_MAX_RESOLVE_LINES));
  }
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < chunks.length && !signal?.aborted) {
      const chunk = chunks[next]!;
      next += 1;
      // The detail page hands over the request itself, which carries its `organizationId`;
      // only the account is named, as before issue #3742 opened the buyer to an Organization.
      const answers = await resolveChunk(
        { customerAccountId: buyer.customerAccountId, salesChannelId: buyer.salesChannelId ?? null },
        chunk,
        signal,
      );
      if (signal?.aborted) return;
      onChunk(answers);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CUSTOMER_PRICE_CHUNKS_IN_FLIGHT, chunks.length) }, worker));
}

async function resolveChunk(
  buyer: ProbeBuyer,
  chunk: readonly CustomerPriceLine[],
  signal: AbortSignal | undefined,
): Promise<CustomerPriceAnswers> {
  try {
    const resolved = await resolveCustomerPriceChunk(buyer, chunk, signal);
    const answers = new Map<string, ReferenceAmount | null>();
    for (const [key, price] of resolved) {
      // The resolver's four-place decimal, as a quote line stores a reference
      // (owner ruling of 2026-10-25): unrounded, read as a decimal before it is
      // a number (review 2, finding 3 of release 0.108.0).
      answers.set(key, price === null ? null : { amount: Number(unitPriceHalfUp(price.amount)), currency: price.currency });
    }
    return answers;
  } catch {
    return new Map(chunk.map((line) => [line.key, null]));
  }
}

/**
 * One call of the admin price explanation (`POST /api/v1/admin/price-books/resolve`) for at most
 * {@link PRICE_BOOK_MAX_RESOLVE_LINES} lines: the price `buyer` pays for each, by line key, as the
 * resolver sends it (`null` = no price). An answer is matched to its line by **key**, never by its
 * position in the reply, so it can never land on another line; a line the reply leaves out is
 * `null`, and a key the chunk did not ask about is dropped.
 *
 * Unlike {@link resolveCustomerPrices}, a failure is **not** swallowed: it rejects with the
 * error as it came (the admin kit's `ApiError`, or a network error), so a caller that retries —
 * the *New quote* page's prefill queue (issue #3742) — can tell a refusal from "no price".
 */
export async function resolveCustomerPriceChunk(
  buyer: CustomerPriceBuyer,
  chunk: readonly CustomerPriceLine[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, ResolvedCustomerPrice | null>> {
  const answers = new Map<string, ResolvedCustomerPrice | null>(chunk.map((line) => [line.key, null]));
  // Feature 160 — the price explanation, which replaced
  // `GET /api/v1/admin/products/:id/resolved-price` with the same scope.
  const res = await apiClient.post<{
    data: Array<{ key: string; price: { amount: string; currency: string } | null }>;
  }>(
    '/api/v1/admin/price-books/resolve',
    {
      ...(buyer.salesChannelId ? { salesChannelId: buyer.salesChannelId } : {}),
      buyer: {
        ...(buyer.organizationId ? { organizationId: buyer.organizationId } : {}),
        customerAccountId: buyer.customerAccountId,
      },
      lines: chunk.map((line) => ({
        key: line.key,
        productId: line.productId,
        ...(line.variantId ? { variantId: line.variantId } : {}),
        quantity: line.quantity > 0 ? line.quantity : 1,
      })),
    },
    signal ? { signal } : undefined,
  );
  for (const resolved of res.data) {
    // Only a key this chunk asked about: an answer can never land on another line.
    if (!answers.has(resolved.key) || !resolved.price) continue;
    answers.set(resolved.key, { amount: resolved.price.amount, currency: resolved.price.currency });
  }
  return answers;
}

/** The reference cell: the amount, then what kind of price it is. */
export function ReferenceCell({
  view,
  perBaseUnit,
}: {
  view: ReferenceView;
  /**
   * The line is sold in a packaging unit: its reference is the price of one
   * base unit, never of the package (T6), so the cell says so. Overview and
   * Modify pass the same answer for the same line (review fix N4).
   */
  perBaseUnit: boolean;
}): ReactNode {
  const t = useTranslation('core');
  const format = useRfqNumberFormat();
  if (view.kind === 'pending') return <span className="text-muted-foreground">—</span>;
  if (view.kind === 'none') {
    return <span className="text-xs text-muted-foreground">{t('rfq.detail.reference.none')}</span>;
  }
  return (
    <div className="space-y-0.5">
      <div className="tabular-nums">
        {format.unitMoney(view.price.amount, view.price.currency)}
      </div>
      <div className="flex flex-wrap gap-x-1 text-xs text-muted-foreground">
        <span>
          {view.kind === 'atRequest'
            ? t('rfq.detail.reference.atRequest')
            : t('rfq.detail.reference.current')}
        </span>
        {perBaseUnit ? <span>· {t('rfq.detail.reference.perBaseUnit')}</span> : null}
      </div>
    </div>
  );
}

/**
 * The difference cell: amount over percentage, signed, or "—" when it cannot
 * be computed (FR-005). The sign is spelled out, never carried by colour alone.
 */
export function DifferenceCell({
  price,
  currency,
  reference,
}: {
  price: number | null;
  currency: string;
  reference: ReferenceAmount | null;
}): ReactNode {
  const format = useRfqNumberFormat();
  const difference = referenceDifference(price, currency, reference);
  if (difference === null) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="space-y-0.5 tabular-nums">
      <div>
        {format.signedUnitAmount(difference.amount)} {currency}
      </div>
      <div className="text-xs text-muted-foreground">
        {difference.percent !== null ? format.signedPercent(difference.percent) : '—'}
      </div>
    </div>
  );
}

/**
 * Issue #1542 (UX audit 2026-11-17, SALES-16) — Modify's reference and the typed price's
 * difference from it in one cell ("120.00 PLN · −8.00 %" over "at request"), so a line is
 * seven columns, not eight (Miller's Law). The percentage is the figure an operator scans;
 * the signed amount stands in only where there is no percentage (a zero reference). The
 * difference is named for a screen reader, which reads the cell without its column header.
 */
export function ReferenceDifferenceCell({
  view,
  perBaseUnit,
  price,
  currency,
}: {
  view: ReferenceView;
  /** As `ReferenceCell`'s: the reference is the price of one base unit. */
  perBaseUnit: boolean;
  /** The price typed on the line; `null` while none is. */
  price: number | null;
  /** The line's currency: a reference in another one has no difference (FR-005). */
  currency: string;
}): ReactNode {
  const t = useTranslation('core');
  const format = useRfqNumberFormat();
  if (view.kind === 'pending') return <span className="text-muted-foreground">—</span>;
  if (view.kind === 'none') {
    return <span className="text-xs text-muted-foreground">{t('rfq.detail.reference.none')}</span>;
  }
  const difference = referenceDifference(price, currency, view.price);
  return (
    <div className="space-y-0.5">
      <div className="tabular-nums">
        {format.unitMoney(view.price.amount, view.price.currency)}
        {difference !== null ? (
          <span className="text-muted-foreground">
            {' · '}
            <span className="sr-only">{t('rfq.detail.reference.column.difference')} </span>
            {difference.percent !== null
              ? format.signedPercent(difference.percent)
              : `${format.signedUnitAmount(difference.amount)} ${currency}`}
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-x-1 text-xs text-muted-foreground">
        <span>
          {view.kind === 'atRequest'
            ? t('rfq.detail.reference.atRequest')
            : t('rfq.detail.reference.current')}
        </span>
        {perBaseUnit ? <span>· {t('rfq.detail.reference.perBaseUnit')}</span> : null}
      </div>
    </div>
  );
}

/** A line the probe asks about: one with no stored reference. */
interface ProbeLine {
  id: string;
  productId: string;
  variantId: string | null;
  quantity: number;
}

interface ProbeRequest {
  buyer: { customerAccountId: string; salesChannelId: string | null };
  lines: ProbeLine[];
}

/** The request lines `useCurrentPrices` reads. */
export type ProbedLine = ReferenceLine & {
  productId: string;
  variantId?: string | null;
  quantity: number;
};

/**
 * Everything the probe depends on, as one string: equal content gives an equal
 * key, so a refresh that changed none of it re-runs nothing.
 */
function probeKeyOf(rfq: (ProbeBuyer & { items: readonly ProbedLine[] }) | null): string | null {
  if (rfq === null) return null;
  const request: ProbeRequest = {
    buyer: { customerAccountId: rfq.customerAccountId, salesChannelId: rfq.salesChannelId ?? null },
    lines: rfq.items
      .filter((item) => !item.referencePrice)
      .map((item) => ({
        id: item.id,
        productId: item.productId,
        variantId: item.variantId ?? null,
        quantity: item.quantity,
      })),
  };
  return JSON.stringify(request);
}

/** What one line's answer was asked for; a different signature is a different question. */
function signatureOf(buyer: ProbeRequest['buyer'], line: ProbeLine): string {
  return JSON.stringify([buyer.customerAccountId, buyer.salesChannelId, line.productId, line.variantId, line.quantity]);
}

/**
 * The customer's current price for every line of `rfq` with no stored
 * reference (FR-006), read by Overview and Modify alike.
 *
 * Batched and incremental (review fix S4, issue #943): the lines go through
 * {@link resolveCustomerPrices}, in chunks of at most 200, and each chunk's
 * answers are set at once — one render per chunk, not one per line; keyed on
 * the probed lines' content rather than on the request object, so a refresh
 * that changed none of them asks nothing again; a line whose product, variant
 * or quantity changed — or every line, when the buyer or channel did — is
 * asked again, and the previous answers stay shown meanwhile instead of
 * flashing back to "—". A chunk that fails answers "no price" for its own
 * lines only. Leaving the screen aborts what is in flight; StrictMode's
 * mount–unmount–mount is the same abort, followed by a second run that asks
 * again, because a line is recorded as answered only when its answer arrives.
 */
export function useCurrentPrices(
  rfq: (ProbeBuyer & { items: readonly ProbedLine[] }) | null,
): CurrentPrices {
  const key = useMemo(() => probeKeyOf(rfq), [rfq]);
  const [prices, setPrices] = useState<CurrentPrices>({});
  const answered = useRef(new Map<string, string>());

  useEffect(() => {
    if (key === null) return undefined;
    const { buyer, lines } = JSON.parse(key) as ProbeRequest;
    const controller = new AbortController();
    const present = new Set(lines.map((line) => line.id));
    for (const id of [...answered.current.keys()]) {
      if (!present.has(id)) answered.current.delete(id);
    }
    setPrices((previous) => {
      const stale = Object.keys(previous).filter((id) => !present.has(id));
      if (stale.length === 0) return previous;
      const next = { ...previous };
      for (const id of stale) delete next[id];
      return next;
    });
    const asked = lines.filter((line) => answered.current.get(line.id) !== signatureOf(buyer, line));
    if (asked.length === 0) return (): void => controller.abort();
    const signatures = new Map(asked.map((line) => [line.id, signatureOf(buyer, line)]));
    void resolveCustomerPrices(
      buyer,
      asked.map((line) => ({ key: line.id, productId: line.productId, variantId: line.variantId, quantity: line.quantity })),
      (answers) => {
        for (const id of answers.keys()) answered.current.set(id, signatures.get(id)!);
        setPrices((previous) => {
          const next = { ...previous };
          for (const [id, price] of answers) next[id] = price;
          return next;
        });
      },
      controller.signal,
    );
    return (): void => {
      controller.abort();
    };
  }, [key]);

  return prices;
}
