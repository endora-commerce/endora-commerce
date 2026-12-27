import { describe, expect, it, vi } from 'vitest';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import { runDeferredInvoiceSweepTick, startDeferredInvoiceSweep } from './deferred-invoice-sweep-worker.js';

const log = () => ({ warn: vi.fn(), info: vi.fn() }) as unknown as PlatformLogger & { warn: ReturnType<typeof vi.fn> };

describe('the sweep of the invoices that wait for a return (#2903)', () => {
  it('does nothing, and opens no scope, while no order waits', async () => {
    const resumeAll = vi.fn();
    await runDeferredInvoiceSweepTick({ hasWaiting: async () => false, resumeAll, log: log() });
    expect(resumeAll).not.toHaveBeenCalled();
  });

  it('issues what waits, inside a scope', async () => {
    let scoped = false;
    await runDeferredInvoiceSweepTick({
      hasWaiting: async () => true,
      resumeAll: async () => {
        scoped = getTenantContext() !== undefined;
      },
      log: log(),
    });
    expect(scoped).toBe(true);
  });

  it('runs when the question fails, and leaves a failed pass to the next tick', async () => {
    const logger = log();
    const resumeAll = vi.fn(async () => {
      throw new Error('no database');
    });
    await runDeferredInvoiceSweepTick({
      hasWaiting: async () => {
        throw new Error('no answer');
      },
      resumeAll,
      log: logger,
    });
    expect(resumeAll).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith({ error: 'no database' }, expect.any(String));
  });

  it('starts nothing in a process that consumes no queue', async () => {
    const attach = vi.fn();
    const started = await startDeferredInvoiceSweep({
      processRunsWorkers: false,
      moduleQueueRedis: undefined,
      hasWaiting: async () => true,
      resumeAll: async () => undefined,
      log: log(),
      attach,
      onClose: vi.fn(),
    });
    expect([started, attach.mock.calls.length]).toEqual([false, 0]);
  });
});
