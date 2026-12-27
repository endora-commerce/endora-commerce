import type { AdminZoneProps, QuoteLedPairing } from '@endora-commerce/contracts';
import { ApiError, onUnauthorized, useAuth, useSurfaceFlagsKey } from '@endora-commerce/admin-kit/lib';
import { crmApi } from '../api.js';

/**
 * `specs/209-quote-led-crm/` contracts/admin-surfaces.md §5 — which Opportunity a quote's page
 * shows. Every CRM surface on the quote page (five record tabs, the forwarded tabs, the
 * sidebar panel, the open panel) asks this one question, so a page asks the server **once** per
 * quote id: the callers share one request — while it is in flight, and for a few seconds after,
 * because the tab chunks arrive one by one and the open tab's panel asks after its probe did.
 * After that the next page open asks again, so a pairing created meanwhile shows up.
 *
 * A caller's `AbortSignal` ends its own wait only: the shared request is not aborted by one
 * caller leaving, or the others would be refused with it. A failed request is not kept.
 */

/** How long a page's callers share one answer. */
export const PAIRING_REUSE_MS = 5_000;

const shared = new Map<string, { readonly answer: Promise<QuoteLedPairing | null>; settledAt: number | null }>();

/**
 * Code review (Checkpoint B) — the answers are the reader's: who is signed in and what the
 * surface flags say decide them. A change of either (sign-out and another sign-in, a mode flip)
 * starts afresh, and so does a session the server ended (`401`): nothing one reader was answered
 * is reused for another, or across a mode change.
 */
let scope: string | null = null;

/** Say whose answers these are; a new reader or flag set drops the old ones. */
export function setQuotePairingScope(next: string): void {
  if (scope !== null && scope !== next) shared.clear();
  scope = next;
}

onUnauthorized(() => {
  forgetQuotePairings();
});

/**
 * Keep the shared answers to the session reading them: mounted by every CRM surface on the quote
 * page (the tabs and the sidebar panel), so a sign-in as someone else, or a flag change, drops
 * what the previous one was told before anything reads it again.
 */
export function useQuotePairingScope(): void {
  const me = useAuth().me;
  const flags = useSurfaceFlagsKey();
  const next = `${me?.adminUser.id ?? ''}|${flags}`;
  // During render, not in an effect: the reads this render starts must already see the new scope.
  setQuotePairingScope(next);
}

/**
 * The pairing, or `null` when the caller may not read the quote (404 — `crm:read` without
 * `rfqs:read` or `rfqs:handle`, or a quote outside their reach). Any other failure rejects.
 */
export function readQuotePairing(quoteRequestId: string, signal?: AbortSignal): Promise<QuoteLedPairing | null> {
  const known = shared.get(quoteRequestId);
  if (known !== undefined && (known.settledAt === null || Date.now() - known.settledAt < PAIRING_REUSE_MS)) {
    return withSignal(known.answer, signal);
  }
  const entry: { answer: Promise<QuoteLedPairing | null>; settledAt: number | null } = {
    answer: Promise.resolve(null),
    settledAt: null,
  };
  entry.answer = crmApi.quoteRequestPairing(quoteRequestId).then(
    (pairing): QuoteLedPairing | null => {
      entry.settledAt = Date.now();
      return pairing;
    },
    (err: unknown) => {
      if (err instanceof ApiError && (err.status === 404 || err.status === 403)) {
        entry.settledAt = Date.now();
        return null;
      }
      if (shared.get(quoteRequestId) === entry) shared.delete(quoteRequestId);
      throw err;
    },
  );
  shared.set(quoteRequestId, entry);
  return withSignal(entry.answer, signal);
}

/** Forget every shared answer — after a write that changes a pairing, and between tests. */
export function forgetQuotePairings(): void {
  shared.clear();
  scope = null;
}

/**
 * The Opportunity the quote's page shows: the pairing's when it was `created`, or a pre-mode
 * 1:1 link's (`legacy`, research R-14 A-8). Every other state — mode off, none, pending, failed,
 * skipped, abandoned, detached — and an unreadable quote show none.
 */
export function pairedOpportunityId(pairing: QuoteLedPairing | null): string | null {
  if (pairing === null || pairing.opportunityId === undefined) return null;
  if (pairing.state === 'created' || pairing.legacy === true) return pairing.opportunityId;
  return null;
}

/** `pairedOpportunityId` of the quote, through the shared request. */
export async function readPairedOpportunityId(quoteRequestId: string, signal?: AbortSignal): Promise<string | null> {
  return pairedOpportunityId(await readQuotePairing(quoteRequestId, signal));
}

function withSignal<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * The record-tab `available` probe of the quote page's CRM tabs (RT16): drawn only for a quote
 * that has an Opportunity to show.
 */
export default async function quoteHasOpportunity(
  props: AdminZoneProps<'quote_request.detail.tabs'>,
  signal: AbortSignal,
): Promise<boolean> {
  return (await readPairedOpportunityId(props.quoteRequestId, signal)) !== null;
}
