import { describe, expect, it, vi } from 'vitest';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import {
  NEWSLETTER_ERASURE_SCOPE_REASON,
  NEWSLETTER_MAINTENANCE_EVERY_MS,
  NEWSLETTER_MAINTENANCE_QUEUE,
  NEWSLETTER_MAINTENANCE_SCHEDULER_ID,
  runNewsletterMaintenanceJob,
  startNewsletterMaintenance,
  type NewsletterMaintenanceJobDeps,
} from './newsletter-maintenance.js';

/**
 * `specs/196-newsletter-consents/` T090 — the `newsletter.maintenance` clock
 * (research R-10, Constitution X), the `forms-maintenance` shape: BullMQ is the
 * clock, a tick carries no data, and the erasure reconciliation reads what is
 * due from the tables on every tick.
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

function erasure(hasWork: () => Promise<boolean> = async () => true) {
  const runScopes: Array<{ kind: string | undefined; mode: string | undefined }> = [];
  const probeScopes: Array<string | undefined> = [];
  const reconcile = vi.fn(async () => {
    const context = getTenantContext();
    runScopes.push({ kind: context?.actor.kind, mode: context?.mode });
    return 0;
  });
  const probe = vi.fn(async () => {
    probeScopes.push(getTenantContext()?.mode);
    return hasWork();
  });
  return { value: { hasWork: probe, reconcile }, reconcile, probe, runScopes, probeScopes };
}

function deps(overrides: Partial<NewsletterMaintenanceJobDeps> = {}): NewsletterMaintenanceJobDeps {
  return { isPresent: () => true, erasure: erasure().value, cleanup: erasure().value, log: { warn: vi.fn() }, ...overrides };
}

describe('the newsletter.maintenance worker (R-10)', () => {
  it('names a queue BullMQ accepts, under a stable scheduler id, once a day', () => {
    expect(NEWSLETTER_MAINTENANCE_QUEUE).toBe('newsletter.maintenance');
    expect(NEWSLETTER_MAINTENANCE_QUEUE).not.toContain(':');
    expect(NEWSLETTER_MAINTENANCE_SCHEDULER_ID).toBe(NEWSLETTER_MAINTENANCE_QUEUE);
    expect(NEWSLETTER_MAINTENANCE_EVERY_MS).toBe(24 * 60 * 60_000);
    expect(NEWSLETTER_ERASURE_SCOPE_REASON.trim()).not.toBe('');
  });

  it('asks nothing and runs nothing while the newsletter is off', async () => {
    const pass = erasure();
    await runNewsletterMaintenanceJob(deps({ isPresent: () => false, erasure: pass.value }));
    expect(pass.probe).not.toHaveBeenCalled();
    expect(pass.reconcile).not.toHaveBeenCalled();
  });

  it('runs send-time cleanup in system scope even when erasure has no work', async () => {
    const pass = erasure(async () => false);
    const cleanup = erasure(async () => true);
    await runNewsletterMaintenanceJob({ ...deps({ erasure: pass.value }), cleanup: cleanup.value });
    expect(pass.probeScopes).toEqual([undefined]);
    expect(cleanup.probeScopes).toEqual([undefined]);
    expect(pass.reconcile).not.toHaveBeenCalled();
    expect(cleanup.runScopes).toEqual([{ kind: 'system', mode: 'system' }]);
  });

  it('enters no scope when neither pass has work', async () => {
    const pass = erasure(async () => false);
    const cleanup = erasure(async () => false);
    await runNewsletterMaintenanceJob({ ...deps({ erasure: pass.value }), cleanup: cleanup.value });
    expect(pass.probeScopes).toEqual([undefined]);
    expect(cleanup.probeScopes).toEqual([undefined]);
    expect(pass.reconcile).not.toHaveBeenCalled();
    expect(cleanup.reconcile).not.toHaveBeenCalled();
  });

  it('probes neither pass while the newsletter is off', async () => {
    const pass = erasure();
    const cleanup = erasure();
    await runNewsletterMaintenanceJob({ ...deps({ isPresent: () => false, erasure: pass.value }), cleanup: cleanup.value });
    expect(pass.probe).not.toHaveBeenCalled();
    expect(cleanup.probe).not.toHaveBeenCalled();
    expect(pass.reconcile).not.toHaveBeenCalled();
    expect(cleanup.reconcile).not.toHaveBeenCalled();
  });

  it('reconciles inside the system scope when there is work, and counts an unanswerable probe as work', async () => {
    const pass = erasure();
    await runNewsletterMaintenanceJob(deps({ erasure: pass.value }));
    expect(pass.runScopes).toEqual([{ kind: 'system', mode: 'system' }]);

    const failing = erasure(async () => {
      throw new Error('no database');
    });
    await runNewsletterMaintenanceJob(deps({ erasure: failing.value }));
    expect(failing.reconcile).toHaveBeenCalledTimes(1);
  });

  it('logs a failed pass — the next tick is the retry — but never absorbs a module switched off', async () => {
    const pass = erasure();
    pass.reconcile.mockRejectedValueOnce(new Error('boom'));
    const log = { warn: vi.fn() };
    await runNewsletterMaintenanceJob(deps({ erasure: pass.value, log }));
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]![0]).toMatchObject({ pass: NEWSLETTER_ERASURE_SCOPE_REASON, error: 'boom' });

    pass.reconcile.mockRejectedValueOnce(new ModuleDisabledError('customer_accounts'));
    await expect(runNewsletterMaintenanceJob(deps({ erasure: pass.value }))).rejects.toBeInstanceOf(ModuleDisabledError);
  });

  it.each([
    ['the process runs none', { processRunsWorkers: false, moduleQueueRedis: {} as never }],
    ['the composition offers no connection', { processRunsWorkers: true, moduleQueueRedis: undefined }],
  ])('builds no consumer and installs no schedule where %s', async (_where, host) => {
    const attach = vi.fn();
    const onClose = vi.fn();
    expect(await startNewsletterMaintenance({ deps: deps(), attach, onClose, ...host })).toBe(false);
    expect(attach).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('attaches one consumer through the seam and upserts a data-less daily schedule under its stable id', async () => {
    bull.queues.length = 0;
    bull.workers.length = 0;
    const attach = vi.fn();
    const closers: Array<() => Promise<void>> = [];
    const pass = erasure();
    const cleanup = erasure();
    const started = await startNewsletterMaintenance({
      deps: deps({ erasure: pass.value, cleanup: cleanup.value }),
      processRunsWorkers: true,
      moduleQueueRedis: {} as never,
      attach,
      onClose: (close) => closers.push(close),
    });

    expect(started).toBe(true);
    expect(attach).toHaveBeenCalledTimes(1);
    expect(bull.workers).toHaveLength(1);
    expect(bull.workers[0]!.name).toBe(NEWSLETTER_MAINTENANCE_QUEUE);
    expect(bull.workers[0]!.options).toMatchObject({ concurrency: 1 });
    expect(bull.queues).toHaveLength(1);
    expect(bull.queues[0]!.upsertJobScheduler).toHaveBeenCalledWith(
      NEWSLETTER_MAINTENANCE_SCHEDULER_ID,
      { every: NEWSLETTER_MAINTENANCE_EVERY_MS },
      { name: 'tick', data: {} },
    );

    await bull.workers[0]!.processor();
    expect(pass.reconcile).toHaveBeenCalledTimes(1);
    expect(cleanup.reconcile).toHaveBeenCalledTimes(1);

    await closers[0]!();
    expect(bull.queues[0]!.close).toHaveBeenCalledTimes(1);
  });
});
