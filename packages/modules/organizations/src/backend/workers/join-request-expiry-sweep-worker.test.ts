import { describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import {
  JOIN_REQUEST_ERASURE_RECONCILE_EVERY_MS,
  JOIN_REQUEST_ERASURE_RECONCILE_JOB,
  JOIN_REQUEST_ERASURE_RECONCILE_SCHEDULER_ID,
  runJoinRequestErasureReconcileTick,
  startJoinRequestExpirySweep,
  type JoinRequestExpirySweepDeps,
} from './join-request-expiry-sweep-worker.js';

/** The consumer's processor and the schedules, captured instead of reaching Redis. */
const bullmq = vi.hoisted(() => ({
  processors: [] as Array<(job: { readonly name: string }) => Promise<void>>,
  schedulers: [] as Array<{ id: string; every: number; name: string }>,
}));

vi.mock('bullmq', () => ({
  Queue: class {
    async upsertJobScheduler(id: string, repeat: { every: number }, template: { name: string }) {
      bullmq.schedulers.push({ id, every: repeat.every, name: template.name });
    }
    async close() {}
  },
  Worker: class {
    constructor(_queue: string, processor: (job: { readonly name: string }) => Promise<void>) {
      bullmq.processors.push(processor);
    }
  },
}));

/**
 * Issue #2242 — the daily reconciliation of the join request's text erasure
 * rides on the expiry sweep's queue as a second job scheduler; the job's name
 * routes it. A module that is off does nothing, so the first tick after it is
 * back on catches up on what the subscriber never saw.
 */
function deps(overrides: Partial<{ present: boolean; reconcile: () => Promise<number> }> = {}) {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const reconcile = vi.fn(overrides.reconcile ?? (async () => 0));
  const sweep = vi.fn(async () => ({ expiredCount: 0, skippedCount: 0 }));
  const input = {
    expiry: { hasExpirable: vi.fn(async () => true), sweepInScope: sweep, reconcileErasuresInScope: reconcile },
    isPresent: () => overrides.present ?? true,
    log,
  } as unknown as JoinRequestExpirySweepDeps;
  return { input, reconcile, sweep, log };
}

describe('the join request erasure reconciliation tick (#2242)', () => {
  it('reconciles in the system scope and logs what it erased', async () => {
    const { input, reconcile, log } = deps({ reconcile: async () => 2 });
    await runJoinRequestErasureReconcileTick(input);
    expect(reconcile).toHaveBeenCalledOnce();
    expect(log.info).toHaveBeenCalledWith({ erasedCount: 2 }, 'organizations: join-request erasure reconciliation finished');
  });

  it('does nothing while the module is off', async () => {
    const { input, reconcile } = deps({ present: false });
    await runJoinRequestErasureReconcileTick(input);
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('logs a refused or failed pass and leaves it to the next tick', async () => {
    const { input, log } = deps({
      reconcile: async () => {
        throw new Error('refused by a hold');
      },
    });
    await expect(runJoinRequestErasureReconcileTick(input)).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith(
      { error: 'refused by a hold' },
      'organizations: the join-request erasure reconciliation failed; the next tick retries',
    );
  });

  it("rethrows the module's absence, as the expiry tick does", async () => {
    const { input } = deps({
      reconcile: async () => {
        throw new ModuleDisabledError('organizations');
      },
    });
    await expect(runJoinRequestErasureReconcileTick(input)).rejects.toBeInstanceOf(ModuleDisabledError);
  });

  it('routes a job by its name in the consumer: the reconciliation job reconciles, any other sweeps', async () => {
    async function consumerOf(input: JoinRequestExpirySweepDeps) {
      bullmq.processors.length = 0;
      await startJoinRequestExpirySweep({
        ...input,
        processRunsWorkers: true,
        moduleQueueRedis: {} as Redis,
        attach: () => {},
        onClose: () => {},
      });
      return bullmq.processors[0]!;
    }

    const reconciling = deps();
    await (await consumerOf(reconciling.input))({ name: JOIN_REQUEST_ERASURE_RECONCILE_JOB });
    expect(reconciling.reconcile).toHaveBeenCalledOnce();
    expect(reconciling.sweep).not.toHaveBeenCalled();

    const sweeping = deps();
    await (await consumerOf(sweeping.input))({ name: 'sweep' });
    expect(sweeping.sweep).toHaveBeenCalledOnce();
    expect(sweeping.reconcile).not.toHaveBeenCalled();
  });

  it('schedules the reconciliation once a day beside the expiry sweep', async () => {
    bullmq.schedulers.length = 0;
    await startJoinRequestExpirySweep({
      ...deps().input,
      processRunsWorkers: true,
      moduleQueueRedis: {} as Redis,
      attach: () => {},
      onClose: () => {},
    });
    expect(bullmq.schedulers).toContainEqual({
      id: JOIN_REQUEST_ERASURE_RECONCILE_SCHEDULER_ID,
      every: JOIN_REQUEST_ERASURE_RECONCILE_EVERY_MS,
      name: JOIN_REQUEST_ERASURE_RECONCILE_JOB,
    });
  });
});
