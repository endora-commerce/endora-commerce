import { describe, expect, it, vi } from 'vitest';
import {
  ORDER_JOIN_EVERY_MS,
  ORDER_JOIN_QUEUE,
  ORDER_JOIN_SCHEDULER_ID,
  startOrderJoins,
} from './order-join-worker.js';

/**
 * BullMQ, stood in for, as in `stage-alert-worker.test.ts`: what is held here is
 * what this module hands it — the queue, the schedule, the one-at-a-time
 * consumer. Without the consumer or the schedule no order would ever join, and
 * the integration tests, which drive the composed tick by hand, would not see it.
 */
const bull = vi.hoisted(() => ({
  queues: [] as Array<{ name: string; upsertJobScheduler: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }>,
  workers: [] as Array<{ name: string; processor: () => Promise<unknown>; options: Record<string, unknown> }>,
}));
vi.mock('bullmq', () => ({
  Queue: class {
    readonly upsertJobScheduler = vi.fn(async () => undefined);
    readonly close = vi.fn(async () => undefined);
    constructor(readonly name: string) {
      bull.queues.push(this);
    }
  },
  Worker: class {
    constructor(
      readonly name: string,
      readonly processor: () => Promise<unknown>,
      readonly options: Record<string, unknown>,
    ) {
      bull.workers.push(this);
    }
  },
}));

const log = { info: vi.fn(), error: vi.fn() };

describe('projects order-join worker', () => {
  it.each([
    ['the process runs none', { processRunsWorkers: false, moduleQueueRedis: {} as never }],
    ['the composition offers no connection', { processRunsWorkers: true, moduleQueueRedis: undefined }],
  ])('builds no consumer and installs no schedule where %s', async (_where, host) => {
    bull.queues.length = 0;
    bull.workers.length = 0;
    const attach = vi.fn();
    const onClose = vi.fn();
    const started = await startOrderJoins({
      joins: { hasWork: async () => true, pass: vi.fn() },
      isPresent: () => true,
      log,
      attach,
      onClose,
      ...host,
    });
    expect(started).toBe(false);
    expect(attach).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect([bull.queues, bull.workers]).toEqual([[], []]);
  });

  it('where the process consumes queues: one consumer, one tick at a time, a pass per due tick, and the 20-second schedule', async () => {
    bull.queues.length = 0;
    bull.workers.length = 0;
    const attach = vi.fn();
    const closers: Array<() => Promise<void>> = [];
    const pass = vi.fn(async () => ({ linked: 0, settled: 0, retried: 0, givenUp: 0 }));
    const redis = {} as never;

    const started = await startOrderJoins({
      joins: { hasWork: async () => true, pass },
      isPresent: () => true,
      log,
      processRunsWorkers: true,
      moduleQueueRedis: redis,
      attach,
      onClose: (close) => closers.push(close),
    });

    expect(started).toBe(true);
    expect(bull.queues.map((queue) => queue.name)).toEqual([ORDER_JOIN_QUEUE]);
    expect(bull.workers.map((worker) => worker.name)).toEqual([ORDER_JOIN_QUEUE]);
    expect(ORDER_JOIN_QUEUE).not.toContain(':');
    // Through the platform's worker seam, which stops it with the module.
    expect(attach).toHaveBeenCalledTimes(1);
    expect(attach).toHaveBeenCalledWith(bull.workers[0]);
    expect(bull.workers[0]?.options).toMatchObject({ connection: redis, concurrency: 1 });
    expect(bull.queues[0]?.upsertJobScheduler).toHaveBeenCalledTimes(1);
    expect(bull.queues[0]?.upsertJobScheduler).toHaveBeenCalledWith(
      ORDER_JOIN_SCHEDULER_ID,
      { every: ORDER_JOIN_EVERY_MS },
      { name: 'join', data: {} },
    );
    expect(ORDER_JOIN_EVERY_MS).toBe(20_000);
    // What BullMQ invokes is the job: a due tick runs one pass.
    await bull.workers[0]?.processor();
    expect(pass).toHaveBeenCalledTimes(1);
    expect(closers).toHaveLength(1);
    await closers[0]?.();
    expect(bull.queues[0]?.close).toHaveBeenCalledTimes(1);
  });
});
