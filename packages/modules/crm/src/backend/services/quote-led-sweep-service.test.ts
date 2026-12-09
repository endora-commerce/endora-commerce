import { describe, expect, it, vi } from 'vitest';
import { PAIRING_MAX_ATTEMPTS } from './quote-led-pairing-service.js';
import {
  LAST_ERROR_PURGE_BATCH,
  QuoteLedSweepService,
  SWEEP_MAX_ROWS,
  claimNextPairingCommand,
  purgeExpiredPairingErrorsCommand,
} from './quote-led-sweep-service.js';

/** `specs/203-quote-led-crm/` T026 — the sweep's retry branch over a fake bus. */
const row = (attempts = 2) => ({ id: 'q', businessId: 'QR-1', organizationId: 'o', state: 'failed' as const, attempts });

function sweep(options: { mode: boolean; rows: Array<ReturnType<typeof row> | null>; retry?: () => Promise<never | 'created'>; timeoutMs?: number }) {
  const rows = [...options.rows];
  const pairing = { settle: vi.fn(async () => true), recordFailure: vi.fn(async () => null) };
  const retry = vi.fn(options.retry ?? (async () => 'created' as const));
  const service = new QuoteLedSweepService({
    commandBus: { run: vi.fn(async () => (rows.length > 0 ? rows.shift() : null)) as never },
    settings: { get: vi.fn(async () => options.mode) } as never,
    pairing,
    retry: retry as never,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });
  return { service, pairing, retry };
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
    expect(pairing.recordFailure).toHaveBeenCalledWith('q', expect.any(Error), { attemptCounted: true });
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
