import { Meilisearch, MeilisearchRequestError } from 'meilisearch';
import { describe, expect, it } from 'vitest';
import {
  awaitIndexTask,
  DEFAULT_INDEX_TASK_TIMEOUT_MS,
  SearchIndexTaskFailed,
  SearchIndexTaskStillRunning,
} from './search-indexer.js';

/**
 * The two ways a Meilisearch task wait ends badly are not one failure, and the
 * indexer used to react to the wrong one.
 *
 * Measured against Meilisearch 1.x through `meilisearch@0.57.0`:
 *
 *  - A task that **genuinely died** comes back from `waitForTask` as a resolved
 *    promise carrying `status: 'failed'` and Meilisearch's own `error`. The
 *    client does not throw. Every one of the indexer's twelve waits discarded
 *    that value, so a refused document batch was indistinguishable from an
 *    applied one and `reindexChannel` returned a document count for an index
 *    Meilisearch had written nothing into.
 *  - A task that is merely **queued behind other work** throws
 *    `MeilisearchTaskTimeOutError`. With the client default of 5000 ms, a
 *    one-document task was measured throwing after 5006 ms and then settling
 *    `succeeded` 10540 ms later — the wait expired, the task was never in
 *    trouble.
 *
 * So the old code failed loudly on the benign case and silently on the
 * malignant one. These tests pin the inversion shut.
 */

type Waiter = Parameters<typeof awaitIndexTask>[0];

function waiterResolving(task: { status: string; error?: unknown }): Waiter {
  return {
    waitForTask: async () => task as never,
  } as Waiter;
}

function waiterThrowing(error: Error): Waiter {
  return {
    waitForTask: async () => {
      throw error;
    },
  } as Waiter;
}

/** The shape `meilisearch` raises; matched on `name`, never on identity. */
function taskTimeOutError(): Error {
  const err = new Error('timeout of 5000ms has exceeded on task 210203 when waiting for it to be resolved.');
  err.name = 'MeilisearchTaskTimeOutError';
  return err;
}

describe('awaitIndexTask', () => {
  it('returns when the task succeeded', async () => {
    await expect(
      awaitIndexTask(waiterResolving({ status: 'succeeded' }), { taskUid: 1 }, 'wipe', 1000),
    ).resolves.toBeUndefined();
  });

  it('throws SearchIndexTaskFailed when the task came back failed', async () => {
    // The whole point: `waitForTask` RESOLVED. Nothing threw. Before this
    // existed, the indexer read that as success.
    const waiter = waiterResolving({
      status: 'failed',
      error: {
        message: "Document doesn't have a `id` attribute.",
        code: 'missing_document_id',
      },
    });
    await expect(
      awaitIndexTask(waiter, { taskUid: 7 }, 'document batch', 1000),
    ).rejects.toBeInstanceOf(SearchIndexTaskFailed);
  });

  it('carries Meilisearch own diagnosis on the failure', async () => {
    const waiter = waiterResolving({
      status: 'failed',
      error: { message: 'Index `products_x` already exists.', code: 'index_already_exists' },
    });
    const err = await awaitIndexTask(waiter, { taskUid: 9 }, 'index create', 1000).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SearchIndexTaskFailed);
    const failure = err as SearchIndexTaskFailed;
    expect(failure.meilisearchCode).toBe('index_already_exists');
    expect(failure.taskUid).toBe(9);
    expect(failure.what).toBe('index create');
    expect(failure.message).toContain('already exists');
  });

  it('keeps the whole Meilisearch error object and the index uid on the failure (spec 202, R-22 item 7)', async () => {
    // An operator, and the index-sync drain deciding whether to bisect, need the error's `type`
    // and `link` as well as its code and message: nothing Meilisearch said is dropped.
    const error = {
      message: 'Document identifier `"a b"` is invalid.',
      code: 'invalid_document_id',
      type: 'invalid_request',
      link: 'https://docs.meilisearch.com/errors#invalid_document_id',
    };
    const waiter = waiterResolving({ status: 'failed', error, indexUid: 'products_default' } as never);
    const err = await awaitIndexTask(waiter, { taskUid: 11, indexUid: 'products_default' }, 'document batch', 1000).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SearchIndexTaskFailed);
    const failure = err as SearchIndexTaskFailed;
    expect(failure.meilisearchError).toEqual(error);
    expect(failure.indexUid).toBe('products_default');
    expect(failure.meilisearchCode).toBe('invalid_document_id');
  });

  it('takes the index uid from the enqueued task when the settled one names none', async () => {
    const waiter = waiterResolving({ status: 'failed', error: { message: 'm', code: 'internal', type: 'internal' } });
    const err = (await awaitIndexTask(waiter, { taskUid: 12, indexUid: 'products_b2b' }, 'push', 1000).catch(
      (e: unknown) => e,
    )) as SearchIndexTaskFailed;
    expect(err.indexUid).toBe('products_b2b');
    expect(err.meilisearchError).toEqual({ message: 'm', code: 'internal', type: 'internal' });
  });

  it('treats a cancelled task as a failure rather than a success', async () => {
    await expect(
      awaitIndexTask(waiterResolving({ status: 'canceled' }), { taskUid: 3 }, 'wipe', 1000),
    ).rejects.toBeInstanceOf(SearchIndexTaskFailed);
  });

  it('tolerates exactly the Meilisearch codes the caller names', async () => {
    const waiter = waiterResolving({
      status: 'failed',
      error: { message: 'Index `products_x` already exists.', code: 'index_already_exists' },
    });
    // `ensureIndex` races itself whenever two processes index the same channel:
    // both miss `getIndex`, both `createIndex`, one task fails. The index is
    // there either way, which is the whole postcondition.
    await expect(
      awaitIndexTask(waiter, { taskUid: 9 }, 'index create', 1000, ['index_already_exists']),
    ).resolves.toBeUndefined();
  });

  it('does not tolerate a different failure just because a tolerance was named', async () => {
    const waiter = waiterResolving({
      status: 'failed',
      error: { message: 'nope', code: 'invalid_document_id' },
    });
    await expect(
      awaitIndexTask(waiter, { taskUid: 9 }, 'index create', 1000, ['index_already_exists']),
    ).rejects.toBeInstanceOf(SearchIndexTaskFailed);
  });

  it('reports an expired wait as still-running, not as a failure', async () => {
    // A queue this wait outlasted is not a task that died, and the two must not
    // arrive at an operator under one name: the first says "wait longer or
    // raise the setting", the second says "the write was refused".
    const err = await awaitIndexTask(
      waiterThrowing(taskTimeOutError()),
      { taskUid: 210203 },
      'document batch',
      5000,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SearchIndexTaskStillRunning);
    expect(err).not.toBeInstanceOf(SearchIndexTaskFailed);
    const pending = err as SearchIndexTaskStillRunning;
    expect(pending.taskUid).toBe(210203);
    expect(pending.timeoutMs).toBe(5000);
    // The operator's remedy has to be in the sentence, or the sentence is
    // `MeilisearchTaskTimeOutError` with extra steps.
    expect(pending.message).toContain('search.index_task_timeout_seconds');
  });

  it('passes the caller timeout through to the client', async () => {
    let seen: unknown;
    const waiter = {
      waitForTask: async (_uid: number, options: { timeout: number }) => {
        seen = options.timeout;
        return { status: 'succeeded' } as never;
      },
    } as Waiter;
    await awaitIndexTask(waiter, { taskUid: 1 }, 'wipe', 90_000);
    expect(seen).toBe(90_000);
  });

  it('lets an unrelated client error through untouched', async () => {
    const boom = new Error('connect ECONNREFUSED 127.0.0.1:7700');
    await expect(
      awaitIndexTask(waiterThrowing(boom), { taskUid: 1 }, 'wipe', 1000),
    ).rejects.toThrow('ECONNREFUSED');
  });

  describe('through the real client task waiter', () => {
    // Driven through `Meilisearch#tasks` with a stub HTTP client, so the client's own
    // polling — not a hand-written waiter — decides what reaches `awaitIndexTask`.
    const POLL_URL = /\/tasks\/42$/;

    function clientAnswering(answer: (call: number) => unknown): { tasks: Waiter; calls: () => number } {
      let calls = 0;
      const client = new Meilisearch({
        host: 'http://meilisearch.invalid:7700',
        httpClient: async (input, init) => {
          expect(String(input)).toMatch(POLL_URL);
          // As `fetch` does: an aborted signal rejects with its reason.
          if (init?.signal?.aborted) throw init.signal.reason;
          calls += 1;
          return answer(calls);
        },
        defaultWaitOptions: { interval: 1 },
      });
      return { tasks: client.tasks as unknown as Waiter, calls: () => calls };
    }

    it('does not fail the wait on one poll that could not reach the engine', async () => {
      // The task itself is unaffected by a dropped poll; the next poll answers it.
      const { tasks, calls } = clientAnswering((call) => {
        if (call === 1) throw new TypeError('fetch failed');
        return { uid: 42, status: 'succeeded' };
      });
      await expect(awaitIndexTask(tasks, { taskUid: 42 }, 'document batch', 5_000)).resolves.toBeUndefined();
      expect(calls()).toBe(2);
    });

    it('still lets a poll failure that persists reach the caller, after a bounded number of tries', async () => {
      const { tasks, calls } = clientAnswering(() => {
        throw new TypeError('fetch failed');
      });
      const err = await awaitIndexTask(tasks, { taskUid: 42 }, 'document batch', 5_000).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(MeilisearchRequestError);
      expect(err).not.toBeInstanceOf(SearchIndexTaskStillRunning);
      expect(calls()).toBe(3);
    });

    it('reports a task that outlives the wait as still-running', async () => {
      const { tasks } = clientAnswering(() => ({ uid: 42, status: 'processing' }));
      const err = await awaitIndexTask(tasks, { taskUid: 42 }, 'document batch', 30).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SearchIndexTaskStillRunning);
      expect((err as SearchIndexTaskStillRunning).timeoutMs).toBe(30);
    });
  });

  it('defaults far above the client 5000 ms that produced the defect', () => {
    // The client default is 5000 ms and is not a considered number for a task
    // whose wait includes an unbounded queue term.
    expect(DEFAULT_INDEX_TASK_TIMEOUT_MS).toBeGreaterThan(5000);
  });
});
