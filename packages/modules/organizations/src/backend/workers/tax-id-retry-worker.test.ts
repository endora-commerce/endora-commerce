import { describe, expect, it, vi } from 'vitest';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { runTaxIdRetryTick, type TaxIdRetryWorkerDeps } from './tax-id-retry-worker.js';

function deps(over: { present?: boolean; due?: boolean; run?: () => Promise<never> } = {}) {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const hasDue = vi.fn(async () => over.due ?? true);
  const runDue = vi.fn(over.run ?? (async () => ({ answered: 1, unanswered: 0, postponed: 0, dropped: 0 })));
  const input = { retries: { hasDue, runDue }, isPresent: () => over.present ?? true, log } as unknown as TaxIdRetryWorkerDeps;
  return { input, hasDue, runDue, log };
}

describe('the tick of the automatic tax-ID lookups (#1878)', () => {
  it('reads and asks nothing while the module is off', async () => {
    const { input, hasDue, runDue } = deps({ present: false });
    await runTaxIdRetryTick(input);
    expect(hasDue).not.toHaveBeenCalled();
    expect(runDue).not.toHaveBeenCalled();
  });

  it('runs only when something is due', async () => {
    const idle = deps({ due: false });
    await runTaxIdRetryTick(idle.input);
    expect(idle.runDue).not.toHaveBeenCalled();
    const due = deps();
    await runTaxIdRetryTick(due.input);
    expect(due.runDue).toHaveBeenCalledOnce();
  });

  it('leaves a failed run to the next tick, but lets the module’s own refusal through', async () => {
    const failed = deps({ run: async () => Promise.reject(new Error('no connection')) });
    await runTaxIdRetryTick(failed.input);
    expect(failed.log.warn).toHaveBeenCalledOnce();
    const off = deps({ run: async () => Promise.reject(new ModuleDisabledError('organizations')) });
    await expect(runTaxIdRetryTick(off.input)).rejects.toBeInstanceOf(ModuleDisabledError);
  });
});
