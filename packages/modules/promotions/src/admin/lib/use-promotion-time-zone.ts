import { useEffect, useState } from 'react';
import { promotionsClient } from '../api/promotions-client.js';

/** The zone promotion dates are written in, once it is known. */
export function usePromotionTimeZone(): { timeZone: string | null; failed: boolean; retry: () => void } {
  const [timeZone, setTimeZone] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    promotionsClient.timeZone().then(
      (zone) => alive && setTimeZone(zone),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [attempt]);
  return { timeZone, failed, retry: () => setAttempt((n) => n + 1) };
}
