import { describe, expect, it, vi } from 'vitest';
import { ERASURE_WHILE_OFF_EVERY_MS, ERASURE_WHILE_OFF_QUEUE, startErasureWhileOff } from './erasure-while-off-worker.js';

/** Issue #3915 — the daily clock; BullMQ is stood in for, so no connection is opened. */
const bull = vi.hoisted(() => ({
  queues: [] as Array<{ name: string; upsertJobScheduler: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }>,
  workers: [] as Array<{ name: string; processor: () => Promise<unknown> }>,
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
    ) {
      bull.workers.push(this);
    }
  },
}));

const host = () => ({ passes: { runWhileOff: vi.fn(async () => undefined) }, attach: vi.fn(), onClose: vi.fn() });

describe('the daily erasure for modules that are off (#3915)', () => {
  it.each([
    ['the process runs no worker', false, {} as never],
    ['the composition offers no connection', true, undefined],
  ])('starts nothing where %s', async (_where, processRunsWorkers, moduleQueueRedis) => {
    const input = host();
    expect(await startErasureWhileOff({ ...input, processRunsWorkers, moduleQueueRedis })).toBe(false);
    expect(input.attach).not.toHaveBeenCalled();
    expect(bull.queues).toEqual([]);
  });

  it('attaches one consumer, schedules it daily under one id and closes its queue', async () => {
    const input = host();
    expect(await startErasureWhileOff({ ...input, processRunsWorkers: true, moduleQueueRedis: {} as never })).toBe(true);
    expect(input.attach).toHaveBeenCalledWith(bull.workers[0]);
    expect(bull.queues[0]!.upsertJobScheduler).toHaveBeenCalledWith(
      ERASURE_WHILE_OFF_QUEUE,
      { every: ERASURE_WHILE_OFF_EVERY_MS },
      { name: 'tick', data: {} },
    );
    expect(ERASURE_WHILE_OFF_EVERY_MS).toBe(86_400_000);
    await bull.workers[0]!.processor();
    expect(input.passes.runWhileOff).toHaveBeenCalledTimes(1);
    await (input.onClose.mock.calls[0]![0] as () => Promise<void>)();
    expect(bull.queues[0]!.close).toHaveBeenCalled();
  });
});
