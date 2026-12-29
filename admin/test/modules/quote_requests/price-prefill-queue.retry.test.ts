import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import {
  PRICE_PREFILL_MAX_RETRIES,
  PRICE_PREFILL_RATE_LIMIT_FALLBACK_MS,
  PRICE_PREFILL_RETRY_BASE_MS,
} from '../../../../packages/modules/quote_requests/src/admin/lib/price-prefill-queue';
import { flush, req, rig, settle } from './price-prefill-rig';

/**
 * Issue #3742 (part 1) — a failed price request is not "no price". The queue retries a refused
 * or failed question after the pause the answer asks for (`Retry-After` on a 429), or after its
 * own backoff, a bounded number of times; then it reports the line as failed, which the page
 * says and offers to try again. A refusal other than 429 is not retried. A retry never applies
 * to a line that asked again, was removed, or to a disposed queue.
 *
 * Part 2 — the questions travel in batches, so a retry is a **batch's**: a failed call is asked
 * again as one call, carrying only those of its lines that are still current, and only they get
 * its answer or its failure. Another batch is untouched by it.
 */

const envelope = (code: string): never => ({ error: { code, message: code, requestId: 'r' } }) as never;
const rateLimited = (retryAfter?: string): ApiError =>
  new ApiError(429, envelope('RATE_LIMITED'), new Headers(retryAfter === undefined ? {} : { 'Retry-After': retryAfter }));
const serverFault = (): ApiError => new ApiError(503, envelope('INTERNAL'));
const refused = (): ApiError => new ApiError(400, envelope('VALIDATION_FAILED'));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('price prefill queue — retries (issue #3742)', () => {
  it('retries a 429 after the Retry-After it carries, and holds the rest of the queue for that pause', async () => {
    const { calls, results, failures, queue } = rig({ maxInFlight: 1 });
    queue.request(req('p1'));
    await flush();
    queue.request(req('p2'));
    await flush();
    expect(calls.map((c) => c.keys)).toEqual([['p1']]);

    calls[0]!.reject(rateLimited('7'));
    await settle();
    // Every request shares the one budget: nothing is sent into a refusal the server announced.
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(6_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.keys)).toEqual([['p1'], ['p1']]);

    calls[1]!.answer({ p1: '10.00' });
    await settle();
    expect(calls.map((c) => c.keys)).toEqual([['p1'], ['p1'], ['p2']]);
    calls[2]!.answer({ p2: '20.00' });
    await settle();
    expect(results).toEqual([
      ['p1', '10.00'],
      ['p2', '20.00'],
    ]);
    expect(failures).toEqual([]);
  });

  it('reads a Retry-After given as an HTTP date', async () => {
    const { calls, queue } = rig();
    queue.request(req('p1'));
    await flush();
    vi.setSystemTime(new Date('2026-12-29T10:00:00Z'));
    calls[0]!.reject(rateLimited('Tue, 29 Dec 2026 10:00:12 GMT'));
    await settle();
    await vi.advanceTimersByTimeAsync(11_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
  });

  it('falls back to a doubling pause when a 429 carries no readable Retry-After', async () => {
    expect(PRICE_PREFILL_RATE_LIMIT_FALLBACK_MS).toBe(5_000);
    const { calls, queue } = rig();
    queue.request(req('p1'));
    await flush();

    calls[0]!.reject(rateLimited());
    await settle();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);

    calls[1]!.reject(rateLimited('soon'));
    await settle();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(3);
  });

  it('retries a server fault and a network failure with a doubling backoff', async () => {
    expect(PRICE_PREFILL_RETRY_BASE_MS).toBe(1_000);
    const { calls, results, queue } = rig();
    queue.request(req('p1'));
    await flush();

    calls[0]!.reject(serverFault());
    await settle();
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);

    calls[1]!.reject(new TypeError('Failed to fetch'));
    await settle();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(3);

    calls[2]!.answer({ p1: '10.00' });
    await settle();
    expect(results).toEqual([['p1', '10.00']]);
  });

  it('a server fault holds only its own batch, not the rest of the queue', async () => {
    const { calls, queue } = rig({ maxInFlight: 1 });
    queue.request(req('p1'));
    await flush();
    queue.request(req('p2'));
    await flush();
    calls[0]!.reject(serverFault());
    await settle();
    expect(calls.map((c) => c.keys)).toEqual([['p1'], ['p2']]);
  });

  it('retries a failed batch as one call, and reports each of its lines as failed, never as "no price", once the retries are spent', async () => {
    expect(PRICE_PREFILL_MAX_RETRIES).toBe(4);
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1'));
    queue.request(req('p2'));
    await flush();
    for (let attempt = 0; attempt <= PRICE_PREFILL_MAX_RETRIES; attempt += 1) {
      expect(calls).toHaveLength(attempt + 1);
      expect(calls[attempt]!.keys).toEqual(['p1', 'p2']);
      expect(failures).toEqual([]);
      calls[attempt]!.reject(rateLimited('1'));
      await settle();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(calls).toHaveLength(PRICE_PREFILL_MAX_RETRIES + 1);
    expect(failures).toEqual(['p1', 'p2']);
    expect(results).toEqual([]);

    // Asked again (the page's *Try again*), the line gets a fresh set of retries, on its own.
    queue.request(req('p1'));
    await flush();
    expect(calls).toHaveLength(PRICE_PREFILL_MAX_RETRIES + 2);
    expect(calls.at(-1)!.keys).toEqual(['p1']);
    calls.at(-1)!.answer({ p1: '10.00' });
    await settle();
    expect(results).toEqual([['p1', '10.00']]);
  });

  it('does not retry a refusal other than 429: every line of the batch fails at once', async () => {
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1'));
    queue.request(req('p2'));
    await flush();
    calls[0]!.reject(refused());
    await settle();
    expect(failures).toEqual(['p1', 'p2']);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(1);
    expect(results).toEqual([]);
  });

  it('one failed batch leaves only its own lines failed; another batch is priced', async () => {
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1'));
    queue.request(req('p2'));
    await flush();
    queue.request(req('p3'));
    queue.request(req('p4'));
    await flush();
    expect(calls.map((c) => c.keys)).toEqual([
      ['p1', 'p2'],
      ['p3', 'p4'],
    ]);

    calls[0]!.reject(refused());
    calls[1]!.answer({ p3: '30.00', p4: null });
    await settle();
    expect(failures).toEqual(['p1', 'p2']);
    expect(results).toEqual([
      ['p3', '30.00'],
      ['p4', null],
    ]);
  });

  it('a retried batch carries only its lines still current, and only they get its answer', async () => {
    const { calls, results, failures, queue } = rig({ maxInFlight: 4 });
    queue.request(req('p1', 1));
    queue.request(req('p2', 1));
    queue.request(req('p3', 1));
    await flush();
    calls[0]!.reject(serverFault());
    await settle();
    // While the batch waits for its retry: p2 asks again, p3 is removed.
    queue.request(req('p2', 5));
    queue.forget('p3');
    await flush();
    expect(calls.map((c) => c.batch.lines.map((l) => [l.key, l.quantity]))).toEqual([
      [
        ['p1', 1],
        ['p2', 1],
        ['p3', 1],
      ],
      [['p2', 5]],
    ]);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls[2]!.batch.lines.map((l) => [l.key, l.quantity])).toEqual([['p1', 1]]);
    // A reply naming more than it was asked lands on nothing else.
    calls[2]!.answer({ p1: '10.00', p2: '99.00', p3: '99.00' });
    await settle();
    expect(results).toEqual([['p1', '10.00']]);
    calls[1]!.answer({ p2: '9.00' });
    await settle();
    expect(results).toEqual([
      ['p1', '10.00'],
      ['p2', '9.00'],
    ]);
    expect(failures).toEqual([]);
  });

  it('never sends the retry of a batch whose lines were all asked again while it waited', async () => {
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1', 1));
    await flush();
    calls[0]!.reject(rateLimited('3'));
    await settle();
    queue.request(req('p1', 5));
    await flush();
    await vi.advanceTimersByTimeAsync(3_000);
    // The newer question is sent once the pause is over; the older one never again.
    expect(calls.map((c) => c.batch.lines.map((l) => [l.key, l.quantity]))).toEqual([[['p1', 1]], [['p1', 5]]]);
    calls[1]!.answer({ p1: '9.00' });
    await settle();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(2);
    expect(results).toEqual([['p1', '9.00']]);
    expect(failures).toEqual([]);
  });

  it('discards the answer to a retry superseded while it is in flight', async () => {
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1', 1));
    await flush();
    calls[0]!.reject(serverFault());
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
    queue.request(req('p1', 5));
    await flush();
    calls[1]!.answer({ p1: '10.00' });
    await settle();
    expect(results).toEqual([]);
    calls[2]!.answer({ p1: '9.00' });
    await settle();
    expect(results).toEqual([['p1', '9.00']]);
    expect(failures).toEqual([]);
  });

  it('a superseded question that runs out of retries reports no failure for the line', async () => {
    const { calls, failures, queue } = rig();
    queue.request(req('p1', 1));
    await flush();
    calls[0]!.reject(serverFault());
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    queue.request(req('p1', 5));
    await flush();
    calls[1]!.reject(refused());
    await settle();
    expect(failures).toEqual([]);
    calls[2]!.answer({ p1: '9.00' });
    await settle();
    expect(failures).toEqual([]);
  });

  it('never sends or applies the retry of a removed line, even one added back at the same key', async () => {
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1'));
    await flush();
    calls[0]!.reject(rateLimited('2'));
    await settle();
    queue.forget('p1');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(1);

    queue.request(req('p2'));
    await flush();
    calls[1]!.reject(serverFault());
    await settle();
    queue.forget('p2');
    queue.request(req('p2'));
    await flush();
    expect(calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(120_000);
    // Only the line's new question is in flight; the removed one's retry was never sent.
    expect(calls).toHaveLength(3);
    calls[2]!.answer({ p2: '20.00' });
    await settle();
    expect(results).toEqual([['p2', '20.00']]);
    expect(failures).toEqual([]);
  });

  it('sends and applies nothing once disposed, a waiting retry included', async () => {
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1'));
    await flush();
    queue.request(req('p2'));
    await flush();
    calls[0]!.reject(rateLimited('2'));
    calls[1]!.reject(serverFault());
    await settle();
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
    await flush();
    queue.dispose();
    calls[0]!.reject(rateLimited('1'));
    await settle();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(1);
    expect(failures).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
