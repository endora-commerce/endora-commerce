import { useCallback, useEffect, useRef, useState } from 'react';
import type { OpportunityDetail, QuoteLedPairing } from '@endora-commerce/contracts';
import { crmApi } from '../api.js';
import { pairedOpportunityId, readQuotePairing, useQuotePairingScope } from './quote-pairing.js';

/**
 * `specs/203-quote-led-crm/` T061, T063 — the quote's own Opportunity, read for a CRM surface on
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

export function useQuoteOpportunity(quoteRequestId: string): QuoteOpportunity {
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

  const accept = useCallback((next: OpportunityDetail): void => {
    setState((previous) => (previous.phase === 'ready' ? { ...previous, opportunity: next } : previous));
  }, []);

  return { state, reload, accept };
}
