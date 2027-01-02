import { describe, expect, it, vi } from 'vitest';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import {
  NEWSLETTER_ERASURE_SCOPE_REASON,
  NEWSLETTER_MAINTENANCE_EVERY_MS,
  NEWSLETTER_MAINTENANCE_QUEUE,
  NEWSLETTER_MAINTENANCE_SCHEDULER_ID,
  NEWSLETTER_SEND_CLEANUP_SCOPE_REASON,
  runNewsletterMaintenanceJob,
  startNewsletterMaintenance,
  type NewsletterMaintenanceJobDeps,
} from './newsletter-maintenance.js';

/**
 * `specs/196-newsletter-consents/` T090 — the `newsletter.maintenance` clock
 * (research R-10, Constitution X), the `forms-maintenance` shape: BullMQ is the
 * clock, a tick carries no data, and the erasure is the pass the module registers.
 */

const bull = vi.hoisted(() => ({
  queues: [] as Array<{ name: string; upsertJobScheduler: ReturnType<typeof vi.fn>; add: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }>,
  workers: [] as Array<{ name: string; processor: (job: { data: object }) => Promise<unknown>; options: Record<string, unknown> }>,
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
      readonly processor: (job: { data: object }) => Promise<unknown>,
      readonly options: Record<string, unknown>,
    ) {
      bull.workers.push(this);
    }
  },
}));

function cleaning(hasWork: () => Promise<boolean> = async () => true) {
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

/** The pass's handle: presence, lock, scope and log are the platform's (`erasure-pass.test.ts` there). */
const erasure = () => ({ runOnce: vi.fn(async () => 'done' as const) });

const links = (next: string | null = null) => ({ linkAll: vi.fn(async () => ({ next })) });

function deps(overrides: Partial<NewsletterMaintenanceJobDeps> = {}): NewsletterMaintenanceJobDeps {
  return { isPresent: () => true, erasure: erasure(), cleanup: cleaning().value, links: links(), log: { warn: vi.fn() }, ...overrides };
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
    const cleanup = cleaning();
    const linking = links();
    await runNewsletterMaintenanceJob(deps({ isPresent: () => false, erasure: pass, cleanup: cleanup.value, links: linking }));
    expect(linking.linkAll).not.toHaveBeenCalled();
    expect(pass.runOnce).not.toHaveBeenCalled();
    expect(cleanup.probe).not.toHaveBeenCalled();
    expect(cleanup.reconcile).not.toHaveBeenCalled();
  });

  it('does not start later maintenance passes after the newsletter is switched off during erasure reconciliation', async () => {
    let present = true;
    let signalReconcileStarted!: () => void;
    let finishReconcile!: () => void;
    const reconcileStarted = new Promise<void>((resolve) => {
      signalReconcileStarted = resolve;
    });
    const reconcileGate = new Promise<void>((resolve) => {
      finishReconcile = resolve;
    });
    const pass = erasure();
    pass.runOnce.mockImplementation(async () => {
      signalReconcileStarted();
      await reconcileGate;
      return 'done';
    });
    const cleanup = cleaning();
    const linking = links();
    const job = runNewsletterMaintenanceJob(
      deps({ isPresent: () => present, erasure: pass, cleanup: cleanup.value, links: linking }),
    );

    await reconcileStarted;
    present = false;
    finishReconcile();
    await job;

    expect(pass.runOnce).toHaveBeenCalledOnce();
    expect(cleanup.probe).not.toHaveBeenCalled();
    expect(cleanup.reconcile).not.toHaveBeenCalled();
    expect(linking.linkAll).not.toHaveBeenCalled();
  });

  it('runs send-time cleanup in system scope', async () => {
    const pass = erasure();
    const cleanup = cleaning(async () => true);
    await runNewsletterMaintenanceJob({ ...deps({ erasure: pass }), cleanup: cleanup.value });
    expect(cleanup.probeScopes).toEqual([undefined]);
    expect(pass.runOnce).toHaveBeenCalledOnce();
    expect(cleanup.runScopes).toEqual([{ kind: 'system', mode: 'system' }]);
  });

  it('enters no cleanup scope without work', async () => {
    const pass = erasure();
    const cleanup = cleaning(async () => false);
    await runNewsletterMaintenanceJob({ ...deps({ erasure: pass }), cleanup: cleanup.value });
    expect(cleanup.probeScopes).toEqual([undefined]);
    expect(pass.runOnce).toHaveBeenCalledOnce();
    expect(cleanup.reconcile).not.toHaveBeenCalled();
  });

  it('probes neither pass while the newsletter is off', async () => {
    const pass = erasure();
    const cleanup = cleaning();
    const linking = links();
    await runNewsletterMaintenanceJob({ ...deps({ isPresent: () => false, erasure: pass, links: linking }), cleanup: cleanup.value });
    expect(cleanup.probe).not.toHaveBeenCalled();
    expect(pass.runOnce).not.toHaveBeenCalled();
    expect(cleanup.reconcile).not.toHaveBeenCalled();
    expect(linking.linkAll).not.toHaveBeenCalled();
  });

  it('counts an unanswerable probe of the cleanup as work', async () => {
    const failing = cleaning(async () => {
      throw new Error('no database');
    });
    await runNewsletterMaintenanceJob(deps({ cleanup: failing.value }));
    expect(failing.runScopes).toEqual([{ kind: 'system', mode: 'system' }]);
  });

  it('logs a failed cleanup and goes on, but never absorbs a module switched off', async () => {
    const cleanup = cleaning();
    const linking = links();
    cleanup.reconcile.mockRejectedValueOnce(new Error('boom'));
    const log = { warn: vi.fn() };
    await runNewsletterMaintenanceJob(deps({ cleanup: cleanup.value, links: linking, log }));
    expect(log.warn.mock.calls.map(([context]) => context)).toEqual([{ pass: NEWSLETTER_SEND_CLEANUP_SCOPE_REASON, error: 'boom' }]);
    expect(linking.linkAll).toHaveBeenCalledTimes(1);

    cleanup.reconcile.mockRejectedValueOnce(new ModuleDisabledError('customer_accounts'));
    await expect(runNewsletterMaintenanceJob(deps({ cleanup: cleanup.value }))).rejects.toBeInstanceOf(ModuleDisabledError);
    const off = { runOnce: vi.fn(() => Promise.reject(new ModuleDisabledError('customer_accounts'))) };
    await expect(runNewsletterMaintenanceJob(deps({ erasure: off }))).rejects.toBeInstanceOf(ModuleDisabledError);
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
    const cleanup = cleaning();
    const linking = links('sub-9');
    const started = await startNewsletterMaintenance({
      deps: deps({ erasure: pass, cleanup: cleanup.value, links: linking }),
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

    await bull.workers[0]!.processor({ data: {} });
    expect(pass.runOnce).toHaveBeenCalledTimes(1);
    expect(cleanup.reconcile).toHaveBeenCalledTimes(1);
    expect(linking.linkAll).toHaveBeenLastCalledWith(null, expect.any(Function));
    // A bounded run leaves the rest to a job of its own, which erases nothing again.
    expect(bull.queues[0]!.add).toHaveBeenCalledWith('links', { linkAfter: 'sub-9' });
    await bull.workers[0]!.processor({ data: { linkAfter: 'sub-9' } });
    expect(pass.runOnce).toHaveBeenCalledTimes(1);
    expect(cleanup.reconcile).toHaveBeenCalledTimes(1);
    expect(cleanup.probe).toHaveBeenCalledTimes(1);
    expect(linking.linkAll).toHaveBeenLastCalledWith('sub-9', expect.any(Function));

    await closers[0]!();
    expect(bull.queues[0]!.close).toHaveBeenCalledTimes(1);
  });
});
