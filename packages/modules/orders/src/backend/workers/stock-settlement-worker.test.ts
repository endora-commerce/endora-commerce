import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getTenantContext } from '@endora-commerce/platform/tenancy';

/**
 * Issue #3898 — the worker that applies a stock settlement for the screen. BullMQ is replaced by
 * recording classes, so what is under test is the processor the worker is built with, and the wiring
 * that decides whether one is built at all.
 */
interface BuiltWorker {
  name: string;
  processor: (job: { data: { settlementId: string } }) => Promise<unknown>;
  options: Record<string, unknown>;
}
const built: { workers: BuiltWorker[]; queues: FakeQueue[] } = { workers: [], queues: [] };

class FakeQueue {
  readonly add = vi.fn(async () => undefined);
  readonly close = vi.fn(async () => undefined);
  constructor(
    readonly name: string,
    readonly options: Record<string, unknown>,
  ) {
    built.queues.push(this);
  }
}

vi.mock('bullmq', () => ({
  Queue: FakeQueue,
  Worker: class {
    constructor(name: string, processor: BuiltWorker['processor'], options: Record<string, unknown>) {
      built.workers.push({ name, processor, options });
    }
  },
}));

const { STOCK_SETTLEMENT_QUEUE, buildStockSettlementWorker, enqueueStockSettlement, startStockSettlementWorker } = await import(
  './stock-settlement-worker.js'
);

const redis = { fake: 'redis' } as never;
const quiet = { info: vi.fn(), warn: vi.fn(), error: () => undefined };
const ID = '0b6f3d5e-9a51-4d2a-8f43-1f3c7a9b2e10';

beforeEach(() => {
  built.workers.length = 0;
  built.queues.length = 0;
  quiet.info.mockReset();
});

describe('the stock settlement worker (issue #3898)', () => {
  it('consumes the module`s own queue, one settlement at a time', () => {
    buildStockSettlementWorker({ redis, settlements: { apply: async () => ({ refused: 'inventory_off' }) }, log: quiet });
    expect(built.workers[0]!.name).toBe('orders.stock_settlement');
    expect(STOCK_SETTLEMENT_QUEUE).toBe('orders.stock_settlement');
    expect(built.workers[0]!.options).toEqual({ connection: redis, concurrency: 1 });
  });

  it('applies the settlement the job names, inside a system scope it establishes itself', async () => {
    const seen: Array<string | undefined> = [];
    const apply = vi.fn(async () => {
      seen.push(getTenantContext()?.actor.kind);
      return { refused: 'consume_on_sent_off' as const, settlementId: ID, paused: true as const };
    });
    buildStockSettlementWorker({ redis, settlements: { apply }, log: quiet });
    expect(getTenantContext()).toBeUndefined();
    await built.workers[0]!.processor({ data: { settlementId: ID } });

    expect(apply).toHaveBeenCalledWith(ID);
    expect(seen).toEqual(['system']);
    // A pause is not a failure: the operator carries on by starting it again.
    expect(quiet.info).toHaveBeenCalledWith({ settlementId: ID, refused: 'consume_on_sent_off', paused: true }, expect.stringContaining('did not run'));
  });

  it('fails the job when a batch fails: the batch rolled back, and starting it again carries on', async () => {
    buildStockSettlementWorker({
      redis,
      settlements: {
        apply: async () => {
          throw new Error('deadlock detected');
        },
      },
      log: quiet,
    });
    await expect(built.workers[0]!.processor({ data: { settlementId: ID } })).rejects.toThrow('deadlock detected');
  });

  it('is enqueued with the settlement id, and never retried by itself', async () => {
    const queue = new FakeQueue('orders.stock_settlement', {});
    await enqueueStockSettlement(queue as never, ID);
    expect(queue.add).toHaveBeenCalledWith('apply', { settlementId: ID }, { attempts: 1 });
  });
});

describe('startStockSettlementWorker — whether a consumer is built at all', () => {
  const start = (host: { processRunsWorkers: boolean; moduleQueueRedis: unknown }) => {
    const attach = vi.fn();
    const started = startStockSettlementWorker({
      processRunsWorkers: host.processRunsWorkers,
      moduleQueueRedis: host.moduleQueueRedis as never,
      settlements: { apply: async () => ({ refused: 'inventory_off' }) },
      log: quiet,
      attach,
    });
    return { attach, started };
  };

  it('builds nothing in a process that does not consume queues, or without a connection', () => {
    expect(start({ processRunsWorkers: false, moduleQueueRedis: redis }).started).toBe(false);
    expect(start({ processRunsWorkers: true, moduleQueueRedis: undefined }).started).toBe(false);
    expect(built.workers).toHaveLength(0);
    expect(built.queues).toHaveLength(0);
  });

  it('with both, hands the worker to the platform seam, which stops it, and opens no queue', () => {
    const { attach, started } = start({ processRunsWorkers: true, moduleQueueRedis: redis });
    expect(started).toBe(true);
    expect(attach).toHaveBeenCalledTimes(1);
    expect(built.workers).toHaveLength(1);
    expect(built.queues).toHaveLength(0);
  });
});
