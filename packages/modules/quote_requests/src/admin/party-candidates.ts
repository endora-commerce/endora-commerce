import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { adminQuoteRequestPartyCandidatesResponseSchema } from '@endora-commerce/contracts';
import type { PartyCandidates } from './parties.js';

/**
 * `GET /api/v1/admin/quote-requests/party-candidates` (`specs/199-quote-request-parties/`
 * contracts/admin-api.md §2) — the payer candidates and contacts of a branch, read for the create
 * screen and the *Change parties* dialog. Re-read whenever the branch, the channel (a payer link is
 * usable on a channel or not) or the quote changes; an answer for an earlier question is dropped.
 *
 * A reply the contract does not describe counts as a failed read: the screen offers a retry and
 * sends nothing, rather than guessing at a payer.
 */
export type PartyCandidatesState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; data: PartyCandidates; organizationId: string };

/**
 * The last answer read for a branch: a screen may keep showing it while the next question is in
 * flight (checkpoint B D-5, no layout shift under the pointer), but never judges or sends on it.
 */
export interface PartyCandidatesLast {
  data: PartyCandidates;
  organizationId: string;
}

export function usePartyCandidates(query: {
  organizationId: string;
  salesChannelId?: string | null | undefined;
  quoteRequestId?: string | undefined;
}): PartyCandidatesState & { retry: () => void; last: PartyCandidatesLast | null } {
  const { organizationId } = query;
  const salesChannelId = query.salesChannelId ?? '';
  const quoteRequestId = query.quoteRequestId ?? '';
  const [state, setState] = useState<PartyCandidatesState>({ status: 'idle' });
  const [last, setLast] = useState<PartyCandidatesLast | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback((): void => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (organizationId === '') {
      setState({ status: 'idle' });
      setLast(null);
      return undefined;
    }
    let alive = true;
    setState({ status: 'loading' });
    const params = new URLSearchParams({ organizationId });
    if (salesChannelId !== '') params.set('salesChannelId', salesChannelId);
    if (quoteRequestId !== '') params.set('quoteRequestId', quoteRequestId);
    apiClient
      .get<{ data: unknown }>(`/api/v1/admin/quote-requests/party-candidates?${params.toString()}`)
      .then((res) => {
        if (!alive) return;
        const parsed = adminQuoteRequestPartyCandidatesResponseSchema.safeParse(res?.data);
        if (parsed.success) {
          setState({ status: 'ready', data: parsed.data, organizationId });
          setLast({ data: parsed.data, organizationId });
        } else {
          console.error('[quote_requests] party candidates answered a shape the contract does not describe', {
            organizationId,
            issues: parsed.error.issues,
          });
          setState({ status: 'failed' });
        }
      })
      .catch((error: unknown) => {
        if (!alive) return;
        console.error('[quote_requests] party candidates could not be read', { organizationId, error });
        setState({ status: 'failed' });
      });
    return (): void => {
      alive = false;
    };
  }, [organizationId, salesChannelId, quoteRequestId, attempt]);

  return { ...state, retry, last };
}
