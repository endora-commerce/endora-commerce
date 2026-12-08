import { describe, expect, it, vi } from 'vitest';
import {
  QUOTE_LED_SWEEP_EVERY_MS,
  QUOTE_LED_SWEEP_SCHEDULER_ID,
  ensureQuoteLedSweepSchedule,
  quoteLedSweepTick,
  runQuoteLedSweepJob,
} from './quote-led-sweep-worker.js';

/** `specs/203-quote-led-crm/` T026 — the sweep's clock and tick. */
const log = () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }) as never as {
  error: ReturnType<typeof vi.fn>;
};

describe('quote-led sweep worker', () => {
  it('schedules one job every 60 s under its own scheduler id', async () => {
    const queue = { upsertJobScheduler: vi.fn(async () => undefined) };
    await ensureQuoteLedSweepSchedule(queue as never);
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      QUOTE_LED_SWEEP_SCHEDULER_ID,
      { every: QUOTE_LED_SWEEP_EVERY_MS },
      { name: 'sweep', data: {} },
    );
    expect(QUOTE_LED_SWEEP_EVERY_MS).toBe(60_000);
  });

  it('reads nothing while CRM is off', async () => {
    const branch = vi.fn(async () => undefined);
    await quoteLedSweepTick({ branches: [branch], isPresent: () => false, log: log() as never })();
    expect(branch).not.toHaveBeenCalled();
    const tick = vi.fn(async () => undefined);
    await runQuoteLedSweepJob({ tick, isPresent: () => false, hasWork: async () => true });
    expect(tick).not.toHaveBeenCalled();
    // Present but idle: no scope is entered.
    await runQuoteLedSweepJob({ tick, isPresent: () => true, hasWork: async () => false });
    expect(tick).not.toHaveBeenCalled();
  });

  it('runs every branch; one that throws is logged in full and the next still runs', async () => {
    const logger = log();
    const failure = new Error('boom');
    const second = vi.fn(async () => undefined);
    await quoteLedSweepTick({
      branches: [async () => Promise.reject(failure), second],
      isPresent: () => true,
      log: logger as never,
    })();
    expect(second).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith({ err: failure }, expect.any(String));
  });
});
