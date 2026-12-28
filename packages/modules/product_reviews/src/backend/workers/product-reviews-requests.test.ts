import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { runProductReviewRequestsJob, startProductReviewRequests, type ProductReviewRequestsJobDeps } from './product-reviews-requests.js';

/** `specs/215-product-reviews/` T100 — the clock of the review requests (Constitution X and XVII). */

const bull = vi.hoisted(() => ({
  queues: [] as Array<{ name: string; upsertJobScheduler: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }>,
  workers: [] as Array<{ name: string }>,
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
    constructor(readonly name: string) {
      bull.workers.push(this);
    }
  },
}));

const NOW = new Date('2032-01-01T08:00:00Z');

function harness(options: Partial<ProductReviewRequestsJobDeps> = {}) {
  const calls: string[] = [];
  const warn = vi.fn();
  const deps: ProductReviewRequestsJobDeps = {
    isPresent: () => true,
    hasWork: async () => {
      calls.push(`probe in ${getTenantContext()?.mode ?? 'none'}`);
      return true;
    },
    sweep: async (now) => {
      expect(now).toBe(NOW);
      calls.push(`sweep in ${getTenantContext()?.mode ?? 'none'}`);
    },
    log: { warn },
    ...options,
  };
  return { deps, calls, warn };
}

describe('a tick of the review requests', () => {
  it('probes outside any scope and sweeps in the system scope', async () => {
    const { deps, calls } = harness();
    await runProductReviewRequestsJob(deps, NOW);
    expect(calls).toEqual(['probe in none', 'sweep in system']);
  });

  it('asks its table nothing while the module is off', async () => {
    const { deps, calls } = harness({ isPresent: () => false });
    await runProductReviewRequestsJob(deps, NOW);
    expect(calls).toEqual([]);
  });

  it('opens no scope when nothing is due', async () => {
    const { deps, calls } = harness({ hasWork: async () => false });
    await runProductReviewRequestsJob(deps, NOW);
    expect(calls).toEqual([]);
  });

  it('logs a failed sweep without its message, and does not swallow a module that is off', async () => {
    const failing = harness({
      sweep: async () => {
        throw new TypeError('ada@example.test');
      },
    });
    await runProductReviewRequestsJob(failing.deps, NOW);
    expect(failing.warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(failing.warn.mock.calls)).not.toContain('ada@example.test');
    const off = harness({
      sweep: async () => {
        throw new ModuleDisabledError('product_reviews');
      },
    });
    await expect(runProductReviewRequestsJob(off.deps, NOW)).rejects.toBeInstanceOf(ModuleDisabledError);
  });
});

describe('starting the consumer', () => {
  beforeEach(() => {
    bull.queues.length = 0;
    bull.workers.length = 0;
  });
  const start = (processRunsWorkers: boolean, connection: unknown) => {
    const [attach, closers] = [vi.fn(), [] as Array<() => Promise<void>>];
    const started = startProductReviewRequests({
      deps: harness().deps,
      processRunsWorkers,
      moduleQueueRedis: connection as never,
      attach,
      onClose: (close) => closers.push(close),
    });
    return { started, attach, closers };
  };

  it('starts nothing where the host runs no workers or offers no connection', async () => {
    expect(await start(false, {}).started).toBe(false);
    expect(await start(true, undefined).started).toBe(false);
    expect([bull.queues, bull.workers]).toEqual([[], []]);
  });

  it('ticks every fifteen minutes without data under one id, attached and closed with the host', async () => {
    const { started, attach, closers } = start(true, {});
    expect(await started).toBe(true);
    expect(attach).toHaveBeenCalledWith(bull.workers[0]);
    expect(bull.workers[0]!.name).toBe('product-reviews-requests');
    expect(bull.queues[0]!.upsertJobScheduler.mock.calls).toEqual([
      ['product-reviews-requests', { every: 900_000 }, { name: 'tick', data: {} }],
    ]);
    await closers[0]!();
    expect(bull.queues[0]!.close).toHaveBeenCalledOnce();
  });
});
