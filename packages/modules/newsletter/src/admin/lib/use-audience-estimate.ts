import { useEffect, useState } from 'react';
import type { CampaignAudienceEstimate, EstimateCampaignAudienceRequest } from '@endora-commerce/contracts';
import { newsletterClient } from '../api/newsletter-client.js';

/** Long enough for a run of clicks in the tag list to ask once. */
const SETTLE_MS = 300;

/**
 * Who a send would reach now, for the audience the editor holds, saved or not
 * (issue #3176). `null` until it is known, and when it cannot be read: a count
 * of another audience would mislead.
 */
export function useAudienceEstimate(request: EstimateCampaignAudienceRequest, enabled: boolean): CampaignAudienceEstimate | null {
  const [answer, setAnswer] = useState<{ readonly key: string; readonly estimate: CampaignAudienceEstimate } | null>(null);
  const key = JSON.stringify(request);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const timer = setTimeout(() => {
      Promise.resolve()
        .then(() => newsletterClient.estimateCampaignAudience(JSON.parse(key) as EstimateCampaignAudienceRequest))
        .then((estimate) => {
          if (alive) setAnswer({ key, estimate });
        })
        .catch(() => undefined);
    }, SETTLE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [key, enabled]);
  return enabled && answer?.key === key ? answer.estimate : null;
}
