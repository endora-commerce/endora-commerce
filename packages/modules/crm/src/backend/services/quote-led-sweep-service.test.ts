import { describe, expect, it, vi } from 'vitest';
import { PAIRING_MAX_ATTEMPTS } from './quote-led-pairing-service.js';
import {
  LAST_ERROR_PURGE_BATCH,
  QuoteLedSweepService,
  SWEEP_LEASE_SECONDS,
  SWEEP_MAX_ROWS,
  claimNextPairingCommand,
  purgeExpiredPairingErrorsCommand,
} from './quote-led-sweep-service.js';

/** `specs/209-quote-led-crm/` T026 — the sweep's retry branch over a fake bus. */
const row = (attempts = 2) => ({ id: 'q', businessId: 'QR-1', organizationId: 'o', state: 'failed' as const, attempts });

function sweep(options: {
  mode: boolean | (() => boolean);
  rows: Array<ReturnType<typeof row> | null>;
  retry?: () => Promise<unknown>;
  timeoutMs?: number;
}) {
  const rows = [...options.rows];
  const pairing = { settle: vi.fn(async () => true), recordFailure: vi.fn(async () => null) };
  const retry = vi.fn(options.retry ?? (async () => 'created' as const));
  const log = { error: vi.fn() };
  const mode = options.mode;
  const service = new QuoteLedSweepService({
    commandBus: { run: vi.fn(async () => (rows.length > 0 ? rows.shift() : null)) as never },
    settings: { get: vi.fn(async () => (typeof mode === 'function' ? mode() : mode)) } as never,
    pairing,
    retry: retry as never,
    log,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });
  return { service, pairing, retry, log };
}

describe('quote-led sweep — retry branch', () => {
  it('claims one row at a time with for update skip locked limit 1, counting the run', async () => {
    const command = claimNextPairingCommand();
    const execute = vi.fn(async () => []);
    await command.run({ em: { execute } } as never);
    const [sql] = execute.mock.calls[0] as unknown as [string];
    expect(sql).toMatch(/for update skip locked\s+limit 1/);
    expect(sql).toMatch(/"attempts" = q\."attempts" \+ 1/);
    expect(sql).toMatch(/"state" in \('pending', 'failed'\) and "next_attempt_at" <= now\(\)/);
  });

  it('hands each row’s create the Organization the row is pinned to', async () => {
    const { service, retry } = sweep({ mode: true, rows: [row()] });
    await service.retryDue();
    expect(retry).toHaveBeenCalledWith('q', 'o');
  });

  it('honours a smaller batch limit', async () => {
    const rows = Array.from({ length: 5 }, () => row());
    const pairing = { settle: vi.fn(async () => true), recordFailure: vi.fn(async () => null) };
    const run = vi.fn(async () => (rows.length > 0 ? rows.shift() : null));
    const service = new QuoteLedSweepService({
      commandBus: { run } as never,
      settings: { get: vi.fn(async () => true) } as never,
      pairing,
      retry: vi.fn(async () => 'created' as const),
      maxRows: 2,
      log: { error: vi.fn() },
    });
    expect(await service.retryDue()).toEqual({ retried: 2, abandoned: 0 });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('takes at most fifty rows a tick', async () => {
    const { service, retry } = sweep({ mode: true, rows: Array.from({ length: 60 }, () => row()) });
    expect(await service.retryDue()).toEqual({ retried: SWEEP_MAX_ROWS, abandoned: 0 });
    expect(retry).toHaveBeenCalledTimes(50);
  });

  it('abandons every claimed row with mode_off while the mode is off', async () => {
    const { service, pairing, retry } = sweep({ mode: false, rows: [row(), row()] });
    expect(await service.retryDue()).toEqual({ retried: 0, abandoned: 2 });
    expect(pairing.settle).toHaveBeenCalledWith(expect.objectContaining({ id: 'q' }), 'abandoned', 'mode_off');
    expect(retry).not.toHaveBeenCalled();
  });

  it('gives up a row that has used its attempts without running it again', async () => {
    const { service, pairing, retry } = sweep({ mode: true, rows: [row(PAIRING_MAX_ATTEMPTS + 1)] });
    await service.retryDue();
    expect(pairing.settle).toHaveBeenCalledWith(expect.anything(), 'abandoned', 'attempts_exhausted');
    expect(retry).not.toHaveBeenCalled();
  });

  it('bounds each create and records a timeout as a failure already counted', async () => {
    const { service, pairing } = sweep({ mode: true, rows: [row()], retry: () => new Promise(() => undefined), timeoutMs: 10 });
    await service.retryDue();
    // Review (2026-12-12): the create may still be running, so the row stays hidden from the next
    // claim for at least the lease — a 30 s backoff would let a second tick run it concurrently.
    expect(pairing.recordFailure).toHaveBeenCalledWith('q', expect.any(Error), {
      attemptCounted: true,
      minBackoffMs: SWEEP_LEASE_SECONDS * 1000,
    });
  });
});

describe('quote-led sweep — every row leaves a trace (review: sweep retries)', () => {
  it('records a create that throws, and goes on with the next row', async () => {
    let calls = 0;
    const { service, pairing, retry } = sweep({
      mode: true,
      rows: [row(), row()],
      retry: async () => {
        calls += 1;
        if (calls === 1) throw new Error('database went away');
        return 'created';
      },
    });
    expect(await service.retryDue()).toEqual({ retried: 2, abandoned: 0 });
    expect(retry).toHaveBeenCalledTimes(2);
    expect(pairing.recordFailure).toHaveBeenCalledTimes(1);
    expect(pairing.recordFailure).toHaveBeenCalledWith('q', expect.objectContaining({ message: 'database went away' }), {
      attemptCounted: true,
    });
  });

  it.each(['document-not-found', 'owner-absent'] as const)('records "%s" as a failure naming the quote', async (outcome) => {
    const { service, pairing } = sweep({ mode: true, rows: [row()], retry: async () => outcome });
    await service.retryDue();
    expect(pairing.recordFailure).toHaveBeenCalledWith(
      'q',
      expect.objectContaining({ message: expect.stringContaining('quote q (QR-1)') }),
      { attemptCounted: true },
    );
  });

  it('records nothing for a create that answered', async () => {
    const { service, pairing } = sweep({ mode: true, rows: [row()], retry: async () => 'failed' });
    await service.retryDue();
    expect(pairing.recordFailure).not.toHaveBeenCalled();
  });

  it('asks the mode for each row: switched off mid-batch, the rest are abandoned', async () => {
    let asked = 0;
    const { service, pairing, retry } = sweep({ mode: () => (asked += 1) === 1, rows: [row(), row()] });
    expect(await service.retryDue()).toEqual({ retried: 1, abandoned: 1 });
    expect(retry).toHaveBeenCalledTimes(1);
    expect(pairing.settle).toHaveBeenCalledWith(expect.anything(), 'abandoned', 'mode_off');
  });

  it('a create that throws after its timeout is recorded too, never an unhandled rejection', async () => {
    let reject: (error: Error) => void = () => undefined;
    const { service, pairing } = sweep({
      mode: true,
      rows: [row()],
      retry: () => new Promise((_, no) => (reject = no)),
      timeoutMs: 5,
    });
    await service.retryDue();
    expect(pairing.recordFailure).toHaveBeenCalledTimes(1);
    reject(new Error('late failure'));
    await vi.waitFor(() => expect(pairing.recordFailure).toHaveBeenCalledTimes(2));
    expect(pairing.recordFailure).toHaveBeenLastCalledWith('q', expect.objectContaining({ message: 'late failure' }), {
      attemptCounted: true,
    });
  });
});

describe('quote-led sweep — the retention of a pairing’s error text', () => {
  it('clears only the text of terminal rows past the retention, a bounded batch, unaudited', async () => {
    const execute = vi.fn(async () => [{ id: 'a' }, { id: 'b' }]);
    const result = await purgeExpiredPairingErrorsCommand().run({ em: { execute } } as never);
    expect(result).toEqual({ result: 2, skipAudit: true });
    const [sql, params] = execute.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toMatch(/set "last_error" = null\s/);
    expect(sql).not.toMatch(/"last_error_code" = null|"state" =/);
    expect(sql).toMatch(/"state" in \('skipped', 'abandoned'\) and "last_error" is not null/);
    expect(sql).toMatch(/"updated_at" < now\(\) - interval '90 days'/);
    expect(sql).toMatch(/for update skip locked\s+limit \?/);
    expect(params).toEqual([LAST_ERROR_PURGE_BATCH]);
  });
});
