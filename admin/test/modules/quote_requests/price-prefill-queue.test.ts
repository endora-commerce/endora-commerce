import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRICE_BOOK_MAX_RESOLVE_LINES } from '@endora-commerce/contracts';
import {
  PRICE_PREFILL_BATCH_WINDOW_MS,
  PRICE_PREFILL_MAX_IN_FLIGHT,
  PRICE_PREFILL_MAX_LINES,
} from '../../../../packages/modules/quote_requests/src/admin/lib/price-prefill-queue';
import { flush, req, rig, settle } from './price-prefill-rig';

/**
 * Feature 145, research R-11: the agreed-price prefill on **Create quote request** goes through
 * a small queue, and an answer is applied only while it still answers the line's current
 * question. An answer for a quantity or customer the line no longer has, or for a line that is
 * gone, is discarded; the order answers arrive in does not matter.
 *
 * Issue #3742 (part 2) — the queue **batches**: lines asked close together go in one call of
 * the many-line price explanation, at most `PRICE_BOOK_MAX_RESOLVE_LINES` per call and at most
 * two calls in flight. An answer is matched to its line by key, never by position.
 */

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('price prefill queue — batching', () => {
  it('sends the lines asked within one gathering window as one call, keyed by line', async () => {
    expect(PRICE_PREFILL_BATCH_WINDOW_MS).toBeGreaterThan(0);
    const { calls, results, queue } = rig();
    queue.request(req('p1', 1));
    queue.request(req('p2', 3));
    queue.request(req('p3', 5));
    // Nothing goes out before the window closes, so one confirm's lines travel together.
    await settle();
    expect(calls).toHaveLength(0);

    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.batch).toEqual({
      buyer: { customerId: 'cust-1', organizationId: 'org-1' },
      lines: [
        { key: 'p1', productId: 'p1', quantity: 1 },
        { key: 'p2', productId: 'p2', quantity: 3 },
        { key: 'p3', productId: 'p3', quantity: 5 },
      ],
    });
    calls[0]!.answer({ p1: '10.00', p2: '20.00', p3: null });
    await settle();
    expect(results).toEqual([
      ['p1', '10.00'],
      ['p2', '20.00'],
      ['p3', null],
    ]);
  });

  it('splits a large add into calls of at most PRICE_BOOK_MAX_RESOLVE_LINES lines', async () => {
    expect(PRICE_PREFILL_MAX_LINES).toBe(PRICE_BOOK_MAX_RESOLVE_LINES);
    const { calls, results, queue } = rig();
    for (let i = 1; i <= 1_000; i += 1) queue.request(req(`p${i}`));
    await flush();
    // Two in flight; the rest wait for a free slot.
    expect(calls.map((c) => c.keys.length)).toEqual([200, 200]);
    for (let n = 0; n < 5; n += 1) {
      const call = calls[n]!;
      call.answer(Object.fromEntries(call.keys.map((key) => [key, '1.00'])));
      await settle();
    }
    expect(calls.map((c) => c.keys.length)).toEqual([200, 200, 200, 200, 200]);
    // Every line asked exactly once, in the order it was added.
    expect(calls.flatMap((c) => c.keys)).toEqual(Array.from({ length: 1_000 }, (_, i) => `p${i + 1}`));
    expect(results).toHaveLength(1_000);
  });

  it('keeps at most two calls in flight, and starts the next as one settles', async () => {
    expect(PRICE_PREFILL_MAX_IN_FLIGHT).toBe(2);
    const { calls, results, queue } = rig({ maxLines: 2 });
    for (let i = 1; i <= 6; i += 1) queue.request(req(`p${i}`));
    await flush();
    expect(calls.map((c) => c.keys)).toEqual([
      ['p1', 'p2'],
      ['p3', 'p4'],
    ]);

    calls[1]!.answer({ p3: '30.00', p4: '40.00' });
    await settle();
    expect(calls.map((c) => c.keys)).toEqual([
      ['p1', 'p2'],
      ['p3', 'p4'],
      ['p5', 'p6'],
    ]);
    expect(results).toEqual([
      ['p3', '30.00'],
      ['p4', '40.00'],
    ]);
    queue.dispose();
  });

  it('gathers the lines asked while both slots are busy into one call once a slot frees', async () => {
    const { calls, queue } = rig();
    queue.request(req('p1'));
    await flush();
    queue.request(req('p2'));
    await flush();
    for (let i = 3; i <= 7; i += 1) {
      queue.request(req(`p${i}`));
      await flush();
    }
    expect(calls.map((c) => c.keys)).toEqual([['p1'], ['p2']]);
    calls[0]!.answer({ p1: '1.00' });
    await settle();
    expect(calls.map((c) => c.keys)).toEqual([['p1'], ['p2'], ['p3', 'p4', 'p5', 'p6', 'p7']]);
  });

  it('a call holds one buyer: lines of another customer or channel go in a call of their own', async () => {
    const { calls, queue } = rig({ maxInFlight: 4 });
    queue.request(req('p1', 1, 'cust-1', 'p1', 'ch-1'));
    queue.request(req('p2', 1, 'cust-2', 'p2', 'ch-1'));
    queue.request(req('p3', 1, 'cust-1', 'p3', 'ch-1'));
    queue.request(req('p4', 1, 'cust-1', 'p4', 'ch-2'));
    await flush();
    expect(calls.map((c) => [c.batch.buyer, c.keys])).toEqual([
      [{ customerId: 'cust-1', organizationId: 'org-1', salesChannelId: 'ch-1' }, ['p1', 'p3']],
      [{ customerId: 'cust-2', organizationId: 'org-1', salesChannelId: 'ch-1' }, ['p2']],
      [{ customerId: 'cust-1', organizationId: 'org-1', salesChannelId: 'ch-2' }, ['p4']],
    ]);
  });

  it('matches answers by line key, never by position; a line the answer leaves out has no price, not a failure', async () => {
    const { calls, results, failures, queue } = rig();
    queue.request(req('p1'));
    queue.request(req('p2'));
    queue.request(req('p3'));
    await flush();
    // Answered in another order, with a key nobody asked about and without p2.
    calls[0]!.answer({ p9: '99.00', p3: '30.00', p1: '10.00' });
    await settle();
    expect(new Map(results)).toEqual(
      new Map([
        ['p1', '10.00'],
        ['p2', null],
        ['p3', '30.00'],
      ]),
    );
    expect(results).toHaveLength(3);
    expect(failures).toEqual([]);
  });

  it('applies the answers of calls in whatever order they complete', async () => {
    const { calls, results, queue } = rig();
    queue.request(req('p1'));
    await flush();
    queue.request(req('p2'));
    await flush();
    expect(calls.map((c) => c.keys)).toEqual([['p1'], ['p2']]);

    calls[1]!.answer({ p2: '20.00' });
    await settle();
    calls[0]!.answer({ p1: '10.00' });
    await settle();
    expect(results).toEqual([
      ['p2', '20.00'],
      ['p1', '10.00'],
    ]);
  });

  it('discards an answer whose quantity or customer the line no longer has', async () => {
    const { calls, results, queue } = rig({ maxInFlight: 4 });
    queue.request(req('p1', 1));
    queue.request(req('p2', 1, 'cust-1'));
    await flush();
    queue.request(req('p1', 5));
    queue.request(req('p2', 1, 'cust-2'));
    await flush();
    expect(calls.map((c) => c.keys)).toEqual([['p1', 'p2'], ['p1'], ['p2']]);

    // The newer questions answer first; the older answers arrive afterwards and are dropped.
    calls[1]!.answer({ p1: '9.00' });
    calls[2]!.answer({ p2: '7.00' });
    await settle();
    calls[0]!.answer({ p1: '10.00', p2: '8.00' });
    await settle();
    expect(results).toEqual([
      ['p1', '9.00'],
      ['p2', '7.00'],
    ]);
  });

  it('a line asked again while its call is in flight is asked in the next call, and the rest of the first call still lands', async () => {
    const { calls, results, queue } = rig();
    queue.request(req('p1', 1));
    queue.request(req('p2', 1));
    await flush();
    // While the first call is in flight: p1 asks again, and a new line p3 is added.
    queue.request(req('p1', 5));
    queue.request(req('p3', 1));
    await flush();
    expect(calls.map((c) => c.batch.lines.map((l) => [l.key, l.quantity]))).toEqual([
      [
        ['p1', 1],
        ['p2', 1],
      ],
      [
        ['p1', 5],
        ['p3', 1],
      ],
    ]);

    calls[0]!.answer({ p1: '10.00', p2: '20.00' });
    await settle();
    expect(results).toEqual([['p2', '20.00']]);
    calls[1]!.answer({ p1: '9.00', p3: '30.00' });
    await settle();
    expect(results).toEqual([
      ['p2', '20.00'],
      ['p1', '9.00'],
      ['p3', '30.00'],
    ]);
  });

  it('discards the answer of a removed line, even when the line is added back at the same key', async () => {
    const { calls, results, queue } = rig({ maxInFlight: 4 });
    queue.request(req('p1'));
    queue.request(req('p2'));
    await flush();
    queue.forget('p1');
    calls[0]!.answer({ p1: '10.00', p2: '20.00' });
    await settle();
    expect(results).toEqual([['p2', '20.00']]);

    // Removed while in flight, then added again with the very same question.
    queue.request(req('p3'));
    await flush();
    queue.forget('p3');
    queue.request(req('p3'));
    await flush();
    expect(calls.map((c) => c.keys)).toEqual([['p1', 'p2'], ['p3'], ['p3']]);
    calls[1]!.answer({ p3: '31.00' });
    await settle();
    expect(results).toEqual([['p2', '20.00']]);
    calls[2]!.answer({ p3: '32.00' });
    await settle();
    expect(results).toEqual([
      ['p2', '20.00'],
      ['p3', '32.00'],
    ]);
  });

  it('does not send a line superseded or forgotten before its call started', async () => {
    const { calls, queue } = rig({ maxLines: 2 });
    for (let i = 1; i <= 4; i += 1) queue.request(req(`p${i}`));
    await flush();
    expect(calls).toHaveLength(2);
    // Both slots busy: these wait.
    queue.request(req('p5', 1));
    queue.request(req('p5', 2));
    queue.request(req('p6'));
    queue.forget('p6');
    queue.request(req('p7'));
    await flush();
    expect(calls).toHaveLength(2);

    calls[0]!.answer({ p1: '1.00', p2: '1.00' });
    await settle();
    // p5 is asked once, for its latest quantity; the forgotten p6 is never asked.
    expect(calls).toHaveLength(3);
    expect(calls[2]!.batch.lines.map((l) => [l.key, l.quantity])).toEqual([
      ['p5', 2],
      ['p7', 1],
    ]);
  });

  it('keys questions by line, so two lines of one product are each answered (feature 159, N-31)', async () => {
    const { calls, results, queue } = rig();
    queue.request(req('p1', 5, 'cust-1', 'line-a'));
    queue.request(req('p1', 3, 'cust-1', 'line-b'));
    await flush();
    expect(calls[0]!.batch.lines).toEqual([
      { key: 'line-a', productId: 'p1', quantity: 5 },
      { key: 'line-b', productId: 'p1', quantity: 3 },
    ]);
    calls[0]!.answer({ 'line-b': '9.00', 'line-a': '10.00' });
    await settle();
    expect(new Map(results)).toEqual(
      new Map([
        ['line-a', '10.00'],
        ['line-b', '9.00'],
      ]),
    );
    // Forgetting one line leaves the other's question alone.
    queue.request(req('p1', 6, 'cust-1', 'line-a'));
    queue.request(req('p1', 2, 'cust-1', 'line-b'));
    await flush();
    queue.forget('line-a');
    calls[1]!.answer({ 'line-a': '1.00', 'line-b': '2.00' });
    await settle();
    expect(results.slice(2)).toEqual([['line-b', '2.00']]);
  });

  it('applies nothing once disposed, and sends nothing still gathering or waiting', async () => {
    const { calls, results, queue } = rig({ maxLines: 1, maxInFlight: 1 });
    queue.request(req('p1'));
    queue.request(req('p2'));
    await flush();
    expect(calls).toHaveLength(1);
    queue.request(req('p3'));
    queue.dispose();
    calls[0]!.answer({ p1: '10.00' });
    await flush();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(1);
    expect(results).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
