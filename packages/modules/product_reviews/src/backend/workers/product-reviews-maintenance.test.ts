import { describe, expect, it, vi } from 'vitest';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import {
  PRODUCT_REVIEWS_DRIFT_SCOPE_REASON,
  PRODUCT_REVIEWS_MAINTENANCE_EVERY_MS,
  PRODUCT_REVIEWS_MAINTENANCE_QUEUE,
  PRODUCT_REVIEWS_MAINTENANCE_SCHEDULER_ID,
  PRODUCT_REVIEWS_RETENTION_SCOPE_REASON,
  PRODUCT_REVIEWS_REVERIFY_JOB,
  PRODUCT_REVIEWS_REVERIFY_SCOPE_REASON,
  PRODUCT_REVIEWS_SETTINGS_FINGERPRINT_SCOPE_REASON,
  createReverifyProducer,
  runProductReviewsMaintenanceJob,
  runReverifyJob,
  startProductReviewsMaintenance,
  type ProductReviewsMaintenanceJobDeps,
} from './product-reviews-maintenance.js';

/**
 * The `product-reviews-maintenance` clock (`specs/215-product-reviews/` T024, Constitution X and
 * XVII): BullMQ is the clock and nothing more, presence is asked first and outside any scope.
 */

/** BullMQ, stood in for: what is held here is what this module hands it, and no connection is opened. */
const bull = vi.hoisted(() => ({
  queues: [] as Array<{ name: string; upsertJobScheduler: ReturnType<typeof vi.fn>; add: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }>,
  workers: [] as Array<{ name: string; processor: (job: { name: string; data: unknown }) => Promise<unknown>; options: Record<string, unknown> }>,
}));
vi.mock('bullmq', () => ({
  Queue: class {
    readonly upsertJobScheduler = vi.fn(async () => undefined);
    readonly add = vi.fn(async () => undefined);
    readonly close = vi.fn(async () => undefined);
    constructor(readonly name: string) {
      bull.queues.push(this);
    }
  },
  Worker: class {
    constructor(
      readonly name: string,
      readonly processor: (job: { name: string; data: unknown }) => Promise<unknown>,
      readonly options: Record<string, unknown>,
    ) {
      bull.workers.push(this);
    }
  },
}));

const ORDER = 'a0000000-0000-4000-8000-000000000010';
const NOW = new Date('2032-01-01T08:00:00Z');
/** The settings check last: it drops the storefront's cache, which the others may have changed. */
const PASSES = ['drift', 'retention', 'reverification', 'settingsFingerprint'] as const;
type PassName = (typeof PASSES)[number];

/** The passes, writing down what each was asked and in which scope. */
function harness(options: { erasure?: () => Promise<void>; hasWork?: (pass: PassName) => Promise<boolean>; run?: (pass: PassName) => Promise<void>; report?: { checked: number; changed: number; skipped: number } } = {}) {
  const calls: string[] = [];
  const warn = vi.fn();
  let present = true;
  const scope = (): string => {
    const context = getTenantContext();
    return context ? `${context.mode}/${context.actor.kind}` : 'none';
  };
  const pass = (name: PassName, scopeReason: string) => ({
    scopeReason,
    hasWork: async (now: Date) => {
      expect(now).toBe(NOW);
      calls.push(`probe ${name} in ${scope()}`);
      return options.hasWork ? options.hasWork(name) : true;
    },
    run: async (now: Date) => {
      expect(now).toBe(NOW);
      calls.push(`run ${name} in ${scope()}`);
      await options.run?.(name);
    },
  });
  const deps: ProductReviewsMaintenanceJobDeps = {
    isPresent: () => {
      calls.push(`presence in ${scope()}`);
      return present;
    },
    // The pass's handle: presence, lock, scope and log are the platform's.
    erasure: {
      runOnce: async (now) => {
        calls.push(`erasure in ${scope()}`);
        if (options.erasure !== undefined) expect(now).toBe(NOW);
        await options.erasure?.();
        return 'done';
      },
    },
    drift: pass('drift', PRODUCT_REVIEWS_DRIFT_SCOPE_REASON),
    retention: pass('retention', PRODUCT_REVIEWS_RETENTION_SCOPE_REASON),
    reverification: {
      ...pass('reverification', PRODUCT_REVIEWS_REVERIFY_SCOPE_REASON),
      onOrderEvent: async (request) => {
        calls.push(`${request.trigger} ${request.orderId} in ${scope()}`);
        return options.report ?? { checked: 1, changed: 1, skipped: 0 };
      },
    },
    settingsFingerprint: pass('settingsFingerprint', PRODUCT_REVIEWS_SETTINGS_FINGERPRINT_SCOPE_REASON),
    log: { warn },
  };
  return { deps, calls, warn, switchOff: () => (present = false) };
}

describe('the product-reviews-maintenance run', () => {
  it('asks presence, then probes outside any scope, then runs in the system scope — erasure first', async () => {
    const h = harness();
    await runProductReviewsMaintenanceJob(h.deps, NOW);
    expect(h.calls).toEqual(
      [
        'presence in none',
        'erasure in none',
        ...PASSES.flatMap((pass) => ['presence in none', `probe ${pass} in none`, `run ${pass} in system/system`]),
      ],
    );
    expect(h.warn).not.toHaveBeenCalled();
  });

  it('asks its tables nothing while the module is off', async () => {
    const h = harness();
    h.switchOff();
    await runProductReviewsMaintenanceJob(h.deps, NOW);
    expect(h.calls).toEqual(['presence in none']);
  });

  it('stops between passes when the module is switched off during the run', async () => {
    const early = harness({ erasure: async () => void early.switchOff() });
    await runProductReviewsMaintenanceJob(early.deps, NOW);
    expect(early.calls).toEqual(['presence in none', 'erasure in none', 'presence in none']);
    const h = harness({ run: async () => void h.switchOff() });
    await runProductReviewsMaintenanceJob(h.deps, NOW);
    expect(h.calls.slice(2)).toEqual(['presence in none', 'probe drift in none', 'run drift in system/system', 'presence in none']);
  });

  it('opens no scope for a pass without work', async () => {
    const h = harness({ hasWork: async (pass) => pass === 'drift' });
    await runProductReviewsMaintenanceJob(h.deps, NOW);
    expect(h.calls.filter((call) => call.startsWith('run'))).toEqual(['run drift in system/system']);
  });

  it('runs a pass whose probe could not be answered', async () => {
    const h = harness({ hasWork: () => Promise.reject(new Error('the probe failed')) });
    await runProductReviewsMaintenanceJob(h.deps, NOW);
    expect(h.calls.filter((call) => call.startsWith('run'))).toHaveLength(PASSES.length);
  });

  it('logs a failed pass and goes on with the next one', async () => {
    const h = harness({
      run: async (pass) => {
        if (pass === 'drift') throw new Error('the database went away');
      },
    });
    await runProductReviewsMaintenanceJob(h.deps, NOW);
    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(h.warn.mock.calls[0]![0]).toEqual({
      pass: PRODUCT_REVIEWS_DRIFT_SCOPE_REASON,
      error: 'the database went away',
    });
    expect(h.calls).toContain('run retention in system/system');
  });

  it('does not swallow a refusal that says a module is off', async () => {
    const h = harness({ run: () => Promise.reject(new ModuleDisabledError('product_reviews')) });
    await expect(runProductReviewsMaintenanceJob(h.deps, NOW)).rejects.toBeInstanceOf(ModuleDisabledError);
  });

  it('gives every pass its own reason', () => {
    const { deps } = harness();
    expect(new Set(PASSES.map((pass) => deps[pass].scopeReason)).size).toBe(PASSES.length);
  });
});

describe('starting the consumer', () => {
  const redis = {} as never;

  it('starts nothing where the host runs no workers or offers no connection', async () => {
    const attach = vi.fn();
    const base = { deps: harness().deps, attach, onClose: vi.fn() };
    expect(await startProductReviewsMaintenance({ ...base, processRunsWorkers: false, moduleQueueRedis: redis })).toBe(false);
    expect(await startProductReviewsMaintenance({ ...base, processRunsWorkers: true, moduleQueueRedis: undefined })).toBe(false);
    expect(attach).not.toHaveBeenCalled();
    expect(bull.queues).toEqual([]);
  });

  it('schedules one daily run without data under a stable id, attaches the worker and closes the queue', async () => {
    const attach = vi.fn();
    const closers: Array<() => Promise<void>> = [];
    const h = harness();
    const started = await startProductReviewsMaintenance({
      deps: h.deps,
      attach,
      onClose: (close) => void closers.push(close),
      processRunsWorkers: true,
      moduleQueueRedis: redis,
    });
    expect(started).toBe(true);
    expect(PRODUCT_REVIEWS_MAINTENANCE_QUEUE).toBe('product-reviews-maintenance');
    expect(PRODUCT_REVIEWS_MAINTENANCE_EVERY_MS).toBe(86_400_000);
    const [queue] = bull.queues;
    expect(queue!.name).toBe(PRODUCT_REVIEWS_MAINTENANCE_QUEUE);
    expect(queue!.upsertJobScheduler).toHaveBeenCalledExactlyOnceWith(
      PRODUCT_REVIEWS_MAINTENANCE_SCHEDULER_ID,
      { every: PRODUCT_REVIEWS_MAINTENANCE_EVERY_MS },
      { name: 'tick', data: {} },
    );
    expect(attach).toHaveBeenCalledExactlyOnceWith(bull.workers[0]);
    expect(bull.workers[0]!.options).toMatchObject({ concurrency: 2 });
    // A re-check job goes to its own handler, every other job is the tick.
    const processor = bull.workers[0]!.processor;
    await processor({ name: PRODUCT_REVIEWS_REVERIFY_JOB, data: { trigger: 'revoke', orderId: ORDER } });
    expect(h.calls).toEqual(['presence in none', `revoke ${ORDER} in system/system`]);
    // The passes of this harness hold a fixed clock and fail under a real one: that each was asked is the point.
    await processor({ name: 'tick', data: {} });
    expect(h.calls.slice(2)).toEqual(['presence in none', 'erasure in none', ...PASSES.map(() => 'presence in none')]);
    for (const close of closers) await close();
    expect(queue!.close).toHaveBeenCalledTimes(1);
  });
});

describe('a re-check after an event', () => {
  const request = { trigger: 'settlement', orderId: ORDER } as const;

  it('asks nothing while the module is off', async () => {
    const h = harness();
    h.switchOff();
    await runReverifyJob(h.deps, request);
    expect(h.calls).toEqual(['presence in none']);
  });

  it('fails the job when a review was skipped, so it is tried again, and names counts only', async () => {
    const h = harness({ report: { checked: 3, changed: 1, skipped: 2 } });
    await expect(runReverifyJob(h.deps, request)).rejects.toThrow('product_reviews: 2 of 3 purchases could not be re-checked');
  });

  it('does not pass on the message of what failed', async () => {
    const h = harness();
    h.deps.reverification.onOrderEvent = () => Promise.reject(new Error(`S215-SECRET ${ORDER}`));
    const error = await runReverifyJob(h.deps, request).then(
      () => null,
      (caught: unknown) => caught as Error,
    );
    expect(error).toBeInstanceOf(Error);
    expect(`${error!.message} ${String(error!.cause)}`).not.toMatch(new RegExp(`S215-SECRET|${ORDER}`));
  });

  it('says so when a module is off', async () => {
    const h = harness();
    h.deps.reverification.onOrderEvent = () => Promise.reject(new ModuleDisabledError('returns'));
    await expect(runReverifyJob(h.deps, request)).rejects.toBeInstanceOf(ModuleDisabledError);
  });

  it('is enqueued with the order and the trigger only, after a short wait, and retried', async () => {
    bull.queues.length = 0;
    const producer = createReverifyProducer({} as never);
    expect(bull.queues).toEqual([]);
    expect(await producer.enqueue(request)).toBe(true);
    await producer.enqueue(request);
    expect(bull.queues).toHaveLength(1);
    expect(bull.queues[0]!.name).toBe(PRODUCT_REVIEWS_MAINTENANCE_QUEUE);
    const [name, data, options] = bull.queues[0]!.add.mock.calls[0]! as [string, unknown, { delay: number; attempts: number }];
    expect([name, data]).toEqual([PRODUCT_REVIEWS_REVERIFY_JOB, { trigger: 'settlement', orderId: ORDER }]);
    expect(options.delay).toBeLessThan(30_000);
    expect(options.attempts).toBeGreaterThan(1);
    await producer.close();
    expect(bull.queues[0]!.close).toHaveBeenCalledTimes(1);
  });

  it('is not enqueued without a connection', async () => {
    expect(await createReverifyProducer(undefined).enqueue(request)).toBe(false);
  });
});
