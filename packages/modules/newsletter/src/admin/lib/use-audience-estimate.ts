import { useEffect, useState } from 'react';
import type { CampaignAudienceEstimate, EstimateCampaignAudienceRequest } from '@endora-commerce/contracts';
import { newsletterClient } from '../api/newsletter-client.js';

/** Long enough for a run of clicks in the tag list to ask once. */
const SETTLE_MS = 300;

export type AudienceEstimateState =
  | { readonly status: 'off' | 'loading' | 'failed' }
  | { readonly status: 'ready'; readonly estimate: CampaignAudienceEstimate };

/**
 * Who a send would reach now, for the audience the editor holds, saved or not
 * (issue #3176). `loading` as soon as the audience changes: the count of
 * another one would mislead. `off` while there is nothing to count.
 */
export function useAudienceEstimate(request: EstimateCampaignAudienceRequest, enabled: boolean): AudienceEstimateState {
  const [answer, setAnswer] = useState<{ readonly key: string; readonly state: AudienceEstimateState } | null>(null);
  const key = JSON.stringify(request);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const settle = (state: AudienceEstimateState): void => {
      if (alive) setAnswer({ key, state });
    };
    const timer = setTimeout(() => {
      Promise.resolve()
        .then(() => newsletterClient.estimateCampaignAudience(JSON.parse(key) as EstimateCampaignAudienceRequest))
        .then((estimate) => settle({ status: 'ready', estimate }))
        .catch(() => settle({ status: 'failed' }));
    }, SETTLE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [key, enabled]);
  if (!enabled) return { status: 'off' };
  return answer?.key === key ? answer.state : { status: 'loading' };
}
