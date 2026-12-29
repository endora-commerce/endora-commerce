import { useCallback, useEffect, useRef, useState } from 'react';
import type { OpportunityDetail, QuoteLedPairing } from '@endora-commerce/contracts';
import { crmApi } from '../api.js';
import { forgetQuotePairings, pairedOpportunityId, readQuotePairing, useQuotePairingScope } from './quote-pairing.js';

/**
 * `specs/209-quote-led-crm/` T061, T063 — the quote's own Opportunity, read for a CRM surface on
 * the quote page: the pairing first (through the shared request), then the Opportunity's detail
 * through CRM's own route, so CRM's reach and permission decide what is shown (R-09).
 *
 * - `loading` — reading.
 * - `none` — nothing to show: mode off, no pairing, a pairing not `created` (its failure detail
 *   is never shown, FR-014), or a quote the reader may not read (404).
 * - `failed` — a read failed; `reload` tries again.
 * - `ready` — the detail; `accept` takes a write's answer, `reload` reads it again.
 */
export type QuoteOpportunityState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'none'; readonly pairing: QuoteLedPairing | null }
  | { readonly phase: 'failed' }
  | { readonly phase: 'ready'; readonly pairing: QuoteLedPairing; readonly opportunity: OpportunityDetail };

export interface QuoteOpportunity {
  readonly state: QuoteOpportunityState;
  readonly reload: () => Promise<void>;
  readonly accept: (next: OpportunityDetail) => void;
}

/**
 * When the Opportunity is read again after the quote changed, in milliseconds. CRM moves it in
 * subscribers of the quote's events, which the quote's own answer does not wait for: the first read
 * usually has it, the later ones catch a slower server.
 */
export const FOLLOW_QUOTE_DELAYS_MS: readonly number[] = [300, 1_500, 4_000];

/**
 * Whether `next` says something new of what the quote sets. The version alone does not tell: a
 * recalculated value leaves it as it was. An unchanged answer is dropped, so what an operator is
 * editing in the panel is not disturbed, and so is one older than what is shown.
 */
function followed(shown: OpportunityDetail, next: OpportunityDetail): boolean {
  if (next.version < shown.version) return false;
  return (
    next.version !== shown.version ||
    next.status.code !== shown.status.code ||
    next.value !== shown.value ||
    next.assignee?.id !== shown.assignee?.id
  );
}

/** `quoteRequestVersion`: the quote's version on screen; when it changes, the Opportunity follows. */
export function useQuoteOpportunity(quoteRequestId: string, quoteRequestVersion?: number): QuoteOpportunity {
  useQuotePairingScope();
  const [state, setState] = useState<QuoteOpportunityState>({ phase: 'loading' });
  const sequence = useRef(0);

  const reload = useCallback(async (): Promise<void> => {
    const current = ++sequence.current;
    try {
      const pairing = await readQuotePairing(quoteRequestId);
      const opportunityId = pairedOpportunityId(pairing);
      if (pairing === null || opportunityId === null) {
        if (current === sequence.current) setState({ phase: 'none', pairing });
        return;
      }
      const opportunity = await crmApi.getOpportunity(opportunityId);
      if (current === sequence.current) setState({ phase: 'ready', pairing, opportunity });
    } catch (failure) {
      // Kept in full for the operator's console: the screen says only that the read failed.
      console.error('[crm] the quote page could not read its Opportunity', { quoteRequestId, failure });
      if (current === sequence.current) setState({ phase: 'failed' });
    }
  }, [quoteRequestId]);

  useEffect(() => {
    setState({ phase: 'loading' });
    void reload();
    return (): void => {
      // An answer for a quote this screen has left is not shown on the next one.
      sequence.current += 1;
    };
  }, [reload]);

  /**
   * Read again without leaving the screen: what is shown stays until a newer Opportunity arrives,
   * and stays when the read fails — the panel is as it was, not broken.
   */
  const follow = useCallback(async (opportunityId: string): Promise<void> => {
    const current = sequence.current;
    try {
      const next = await crmApi.getOpportunity(opportunityId);
      if (current !== sequence.current) return;
      setState((previous) =>
        previous.phase === 'ready' &&
        previous.opportunity.id === next.id &&
        followed(previous.opportunity, next)
          ? { ...previous, opportunity: next }
          : previous,
      );
    } catch (failure) {
      console.error('[crm] the quote page could not read its Opportunity again', { opportunityId, failure });
    }
  }, []);

  const shown = useRef(state);
  shown.current = state;
  const loading = state.phase === 'loading';
  const seen = useRef({ quoteRequestId, quoteRequestVersion });
  useEffect(() => {
    if (seen.current.quoteRequestId !== quoteRequestId) {
      seen.current = { quoteRequestId, quoteRequestVersion };
      return undefined;
    }
    // A change during the first read is followed after it: that read may have been too early.
    if (loading || seen.current.quoteRequestVersion === quoteRequestVersion) return undefined;
    seen.current = { quoteRequestId, quoteRequestVersion };
    const readAgain = (): void => {
      const now = shown.current;
      if (now.phase === 'ready') {
        void follow(now.opportunity.id);
        return;
      }
      // The page shares its last pairing answer for a few seconds: asked again, not repeated.
      forgetQuotePairings();
      void reload();
    };
    const timers = FOLLOW_QUOTE_DELAYS_MS.map((delay) => setTimeout(readAgain, delay));
    return (): void => timers.forEach(clearTimeout);
  }, [quoteRequestId, quoteRequestVersion, loading, follow, reload]);

  const accept = useCallback((next: OpportunityDetail): void => {
    // A read under way was asked before this write: its older answer must not replace it.
    sequence.current += 1;
    setState((previous) => (previous.phase === 'ready' ? { ...previous, opportunity: next } : previous));
  }, []);

  return { state, reload, accept };
}
