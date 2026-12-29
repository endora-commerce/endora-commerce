import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import {
  createPricePrefillQueue,
  PRICE_PREFILL_MAX_RETRIES,
  PRICE_PREFILL_RATE_LIMIT_FALLBACK_MS,
  PRICE_PREFILL_RETRY_BASE_MS,
  type PricePrefillRequest,
} from '../../../../packages/modules/quote_requests/src/admin/lib/price-prefill-queue';

/**
 * Issue #3742 (part 1) — a failed price request is not "no price". The queue retries a refused
 * or failed question after the pause the answer asks for (`Retry-After` on a 429), or after its
 * own backoff, a bounded number of times; then it reports the line as failed, which the page
 * says and offers to try again. A refusal other than 429 is not retried. A retry never applies
 * to a line that asked again, was removed, or to a disposed queue.
 */

interface Deferred {
  request: PricePrefillRequest;
  resolve: (amount: string | null) => void;
  reject: (err: unknown) => void;
}

function rig(maxInFlight?: number): {
  calls: Deferred[];
  results: Array<[string, string | null]>;
  failures: string[];
  queue: ReturnType<typeof createPricePrefillQueue>;
} {
  const calls: Deferred[] = [];
  const results: Array<[string, string | null]> = [];
  const failures: string[] = [];
  const queue = createPricePrefillQueue({
    fetch: (request) =>
      new Promise<string | null>((resolve, reject) => {
        calls.push({ request, resolve, reject });
      }),
    onResult: (key, amount) => {
      results.push([key, amount]);
    },
    onFailure: (key) => {
      failures.push(key);
    },
    ...(maxInFlight === undefined ? {} : { maxInFlight }),
  });
  return { calls, results, failures, queue };
}

const req = (productId: string, quantity = 1, key = productId): PricePrefillRequest => ({
  key,
  productId,
  quantity,
  customerId: 'cust-1',
  organizationId: 'org-1',
});

const envelope = (code: string): never => ({ error: { code, message: code, requestId: 'r' } }) as never;
const rateLimited = (retryAfter?: string): ApiError =>
  new ApiError(429, envelope('RATE_LIMITED'), new Headers(retryAfter === undefined ? {} : { 'Retry-After': retryAfter }));
const serverFault = (): ApiError => new ApiError(503, envelope('INTERNAL'));
const refused = (): ApiError => new ApiError(400, envelope('VALIDATION_FAILED'));

/** Let every settled promise's continuations run, without moving the clock. */
const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('price prefill queue — retries (issue #3742)', () => {
  it('retries a 429 after the Retry-After it carries, and holds the rest of the queue for that pause', async () => {
    const { calls, results, failures, queue } = rig(1);
    queue.request(req('p1'));
    queue.request(req('p2'));
    expect(calls.map((c) => c.request.productId)).toEqual(['p1']);

    calls[0]!.reject(rateLimited('7'));
    await flush();
    // Every request shares the one budget: nothing is sent into a refusal the server announced.
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(6_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.request.productId)).toEqual(['p1', 'p1']);

    calls[1]!.resolve('10.00');
    await flush();
    expect(calls.map((c) => c.request.productId)).toEqual(['p1', 'p1', 'p2']);
    calls[2]!.resolve('20.00');
    await flush();
    expect(results).toEqual([
      ['p1', '10.00'],
      ['p2', '20.00'],
    ]);
    expect(failures).toEqual([]);
  });

  it('reads a Retry-After given as an HTTP date', async () => {
    vi.setSystemTime(new Date('2026-12-29T10:00:00Z'));
    const { calls, queue } = rig();
    queue.request(req('p1'));
    calls[0]!.reject(rateLimited('Tue, 29 Dec 2026 10:00:12 GMT'));
    await flush();
    await vi.advanceTimersByTimeAsync(11_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
  });

  it('falls back to a doubling pause when a 429 carries no readable Retry-After', async () => {
    expect(PRICE_PREFILL_RATE_LIMIT_FALLBACK_MS).toBe(5_000);
    const { calls, queue } = rig();
    queue.request(req('p1'));

    calls[0]!.reject(rateLimited());
    await flush();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);

    calls[1]!.reject(rateLimited('soon'));
    await flush();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(3);
  });

  it('retries a server fault and a network failure with a doubling backoff', async () => {
    expect(PRICE_PREFILL_RETRY_BASE_MS).toBe(1_000);
    const { calls, results, queue } = rig();
    queue.request(req('p1'));

    calls[0]!.reject(serverFault());
    await flush();
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);

    calls[1]!.reject(new TypeError('Failed to fetch'));
    await flush();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(3);

    calls[2]!.resolve('10.00');
    await flush();
    expect(results).toEqual([['p1', '10.00']]);
  });

  it('a server fault holds only its own line, not the rest of the queue', async () => {
    const { calls, queue } = rig(1);
    queue.request(req('p1'));
    queue.request(req('p2'));
    calls[0]!.reject(serverFault());
    await flush();
    expect(calls.map((c) => c.request.productId)).toEqual(['p1', 'p2']);
  });

  it('reports the line as failed, never as "no price", once the retries are spent', async () => {
    expect(PRICE_PREFILL_MAX_RETRIES).toBe(4);
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1'));
    for (let attempt = 0; attempt <= PRICE_PREFILL_MAX_RETRIES; attempt += 1) {
      expect(calls).toHaveLength(attempt + 1);
      expect(failures).toEqual([]);
      calls[attempt]!.reject(rateLimited('1'));
      await flush();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(calls).toHaveLength(PRICE_PREFILL_MAX_RETRIES + 1);
    expect(failures).toEqual(['p1']);
    expect(results).toEqual([]);

    // Asked again (the page's *Try again*), the line gets a fresh set of retries.
    queue.request(req('p1'));
    expect(calls).toHaveLength(PRICE_PREFILL_MAX_RETRIES + 2);
    calls.at(-1)!.resolve('10.00');
    await flush();
    expect(results).toEqual([['p1', '10.00']]);
  });

  it('does not retry a refusal other than 429: the line fails at once', async () => {
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1'));
    calls[0]!.reject(refused());
    await flush();
    expect(failures).toEqual(['p1']);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(1);
    expect(results).toEqual([]);
  });

  it('never sends the retry of a question superseded while it waits', async () => {
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1', 1));
    calls[0]!.reject(rateLimited('3'));
    await flush();
    queue.request(req('p1', 5));
    await vi.advanceTimersByTimeAsync(3_000);
    // The newer question is sent once the pause is over; the older one never again.
    expect(calls.map((c) => [c.request.productId, c.request.quantity])).toEqual([
      ['p1', 1],
      ['p1', 5],
    ]);
    calls[1]!.resolve('9.00');
    await flush();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(2);
    expect(results).toEqual([['p1', '9.00']]);
    expect(failures).toEqual([]);
  });

  it('discards the answer to a retry superseded while it is in flight', async () => {
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1', 1));
    calls[0]!.reject(serverFault());
    await flush();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
    queue.request(req('p1', 5));
    calls[1]!.resolve('10.00');
    await flush();
    expect(results).toEqual([]);
    calls[2]!.resolve('9.00');
    await flush();
    expect(results).toEqual([['p1', '9.00']]);
    expect(failures).toEqual([]);
  });

  it('a superseded question that runs out of retries reports no failure for the line', async () => {
    const { calls, failures, queue } = rig();
    queue.request(req('p1', 1));
    calls[0]!.reject(serverFault());
    await flush();
    await vi.advanceTimersByTimeAsync(1_000);
    queue.request(req('p1', 5));
    calls[1]!.reject(refused());
    await flush();
    expect(failures).toEqual([]);
    calls[2]!.resolve('9.00');
    await flush();
    expect(failures).toEqual([]);
  });

  it('never sends or applies the retry of a removed line, even one added back at the same key', async () => {
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1'));
    calls[0]!.reject(rateLimited('2'));
    await flush();
    queue.forget('p1');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(1);

    queue.request(req('p2'));
    calls[1]!.reject(serverFault());
    await flush();
    queue.forget('p2');
    queue.request(req('p2'));
    expect(calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(120_000);
    // Only the line's new question is in flight; the removed one's retry was never sent.
    expect(calls).toHaveLength(3);
    calls[2]!.resolve('20.00');
    await flush();
    expect(results).toEqual([['p2', '20.00']]);
    expect(failures).toEqual([]);
  });

  it('sends and applies nothing once disposed, a waiting retry included', async () => {
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1'));
    queue.request(req('p2'));
    calls[0]!.reject(rateLimited('2'));
    calls[1]!.reject(serverFault());
    await flush();
    queue.dispose();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(2);
    expect(results).toEqual([]);
    expect(failures).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a failure arriving after dispose is neither retried nor reported', async () => {
    const { calls, failures, queue } = rig();
    queue.request(req('p1'));
    queue.dispose();
    calls[0]!.reject(rateLimited('1'));
    await flush();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(1);
    expect(failures).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
