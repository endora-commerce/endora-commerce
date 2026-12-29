import { vi } from 'vitest';
import {
  createPricePrefillQueue,
  PRICE_PREFILL_BATCH_WINDOW_MS,
  type PricePrefillBatch,
  type PricePrefillQueueOptions,
  type PricePrefillRequest,
} from '../../../../packages/modules/quote_requests/src/admin/lib/price-prefill-queue';

/**
 * Issue #3742 (part 2) — the rig the price-prefill queue tests share. Every call the queue
 * makes is held until the test answers it, by line key (`answer`) or with a failure (`reject`).
 * Fake timers only.
 */

export interface HeldCall {
  batch: PricePrefillBatch;
  /** The keys the call asks about, in the order it asks. */
  keys: string[];
  /** Answer the call: the amount per key; a key left out is left out of the reply. */
  answer: (amounts: Record<string, string | null>) => void;
  reject: (err: unknown) => void;
}

export interface Rig {
  calls: HeldCall[];
  results: Array<[string, string | null]>;
  failures: string[];
  queue: ReturnType<typeof createPricePrefillQueue>;
}

export function rig(options: Partial<Pick<PricePrefillQueueOptions, 'maxInFlight' | 'maxLines'>> = {}): Rig {
  const calls: HeldCall[] = [];
  const results: Array<[string, string | null]> = [];
  const failures: string[] = [];
  const queue = createPricePrefillQueue({
    fetch: (batch) =>
      new Promise<ReadonlyMap<string, string | null>>((resolve, reject) => {
        calls.push({
          batch,
          keys: batch.lines.map((line) => line.key),
          answer: (amounts) => resolve(new Map(Object.entries(amounts))),
          reject,
        });
      }),
    onResult: (key, amount) => {
      results.push([key, amount]);
    },
    onFailure: (key) => {
      failures.push(key);
    },
    ...options,
  });
  return { calls, results, failures, queue };
}

/** A line's question; the line is keyed by its product unless `key` says otherwise. */
export const req = (
  productId: string,
  quantity = 1,
  customerId = 'cust-1',
  key = productId,
  salesChannelId?: string,
): PricePrefillRequest => ({
  key,
  productId,
  quantity,
  customerId,
  organizationId: 'org-1',
  ...(salesChannelId === undefined ? {} : { salesChannelId }),
});

/** Let every settled promise's continuations run, without moving the clock. */
export const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

/** Close the queue's gathering window (lines asked so far go out), then settle. */
export const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(PRICE_PREFILL_BATCH_WINDOW_MS);
};
