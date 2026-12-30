import { useCallback, useEffect, useRef, useState } from 'react';
import type { SettlementPreview } from '@endora-commerce/contracts';
import { returnsClient, type SettlementBody } from '../api/returns-client.js';

/** How long the form is left alone before the sum is asked for, so typing an amount asks once. */
const SETTLE_DOWN_MS = 300;

interface Answer {
  readonly asked: string;
  readonly figures?: SettlementPreview;
  readonly error?: unknown;
}

export interface SettlementPreviewState {
  /** `none`: there is nothing to work out. `unreadable`: an amount of the form is no number. */
  readonly status: 'none' | 'unreadable' | 'loading' | 'ready' | 'refused';
  /** Only the figures of the form as it is now; never of an earlier one. */
  readonly figures: SettlementPreview | null;
  readonly error: unknown;
  /** The last figures of a refund: which fields the form shows does not wait for the next answer. */
  readonly lastRefund: SettlementPreview | null;
  /** Asks again for the same form. */
  readonly ask: () => void;
}

/** What the sum depends on: of a deduction's reason, only whether there is one. */
function questionOf(caseId: string, body: SettlementBody, round: number): string {
  const lines = body.lines.map((line) => ({ ...line, ...(line.deductionReason ? { deductionReason: true } : {}) }));
  return JSON.stringify([caseId, round, { ...body, lines }]);
}

/**
 * Issue #3859 — what settling the case as `body` would come to, as the server works it out. An answer
 * counts only for the form it was asked about, so a late one never stands beside newer fields.
 * `body` is `null` where no money is settled; one with an amount that is `NaN` is not asked about.
 */
export function useSettlementPreview(caseId: string, body: SettlementBody | null): SettlementPreviewState {
  const [round, setRound] = useState(0);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [lastRefund, setLastRefund] = useState<SettlementPreview | null>(null);
  const latest = useRef(body);
  useEffect(() => {
    latest.current = body;
  });
  const unreadable =
    body !== null &&
    [...body.lines.map((line) => line.approvedRefundAmount), body.deliveryRefundAmount, body.surchargeRefundAmount].some(Number.isNaN);
  const asked = body && !unreadable ? questionOf(caseId, body, round) : null;
  const askedBefore = useRef(false);

  useEffect(() => {
    if (asked === null) return undefined;
    let live = true;
    const timer = setTimeout(
      () => {
        askedBefore.current = true;
        returnsClient.previewSettlement(caseId, latest.current!).then(
          (figures) => {
            if (!live) return;
            setAnswer({ asked, figures });
            if (figures.resolutionType === 'refund') setLastRefund(figures);
          },
          (error: unknown) => {
            if (live) setAnswer({ asked, error });
          },
        );
      },
      askedBefore.current ? SETTLE_DOWN_MS : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [caseId, asked]);

  const ask = useCallback(() => setRound((n) => n + 1), []);
  const current = answer !== null && answer.asked === asked ? answer : null;
  return {
    status: unreadable ? 'unreadable' : asked === null ? 'none' : !current ? 'loading' : current.figures ? 'ready' : 'refused',
    figures: current?.figures ?? null,
    error: current?.error,
    lastRefund,
    ask,
  };
}
