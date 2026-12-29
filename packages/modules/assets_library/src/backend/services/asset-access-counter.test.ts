import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { AssetAccessCounter, type AssetAccessCounterDeps } from './asset-access-counter.js';
import { dayIn, daysEndingWith, reportingTimeZoneOf } from './reporting-time-zone.js';

const A = '0b8f3c1e-2d4a-4b6c-8e9f-1a2b3c4d5e6f';
const B = '1b8f3c1e-2d4a-4b6c-8e9f-1a2b3c4d5e6f';

/** A counter over a stubbed manager; `written` holds one entry per statement, as its rows. */
function build(over: Partial<AssetAccessCounterDeps> = {}) {
  const written: Array<Array<unknown[]>> = [];
  const execute = vi.fn(async (_sql: string, params: unknown[]) => {
    const rows: unknown[][] = [];
    for (let i = 0; i < params.length; i += 4) rows.push(params.slice(i, i + 4));
    written.push(rows);
    return [];
  });
  const warn = vi.fn();
  const counter = new AssetAccessCounter({
    emFactory: () => ({ fork: () => ({ execute }) }) as unknown as EntityManager,
    timeZone: async () => 'UTC',
    log: { warn },
    now: () => new Date('2026-12-28T23:30:00Z'),
    ...over,
  });
  return { counter, written, execute, warn };
}

afterEach(() => vi.useRealTimers());

describe('AssetAccessCounter', () => {
  it('adds openings of one file, day and kind into one row, written a few seconds later', async () => {
    vi.useFakeTimers();
    const { counter, written } = build();
    counter.record(A, 'qr');
    counter.record(A, 'qr');
    counter.record(A, 'direct');
    expect(written).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(written).toEqual([[[A, '2026-12-28', 'direct', 1], [A, '2026-12-28', 'qr', 2]]]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(written).toHaveLength(1);
  });

  it('counts by the day of the reporting time zone', async () => {
    const { counter, written } = build({ timeZone: async () => 'Europe/Warsaw' });
    counter.record(A, 'qr');
    await counter.writeNow();
    expect(written[0]).toEqual([[A, '2026-12-29', 'qr', 1]]);
  });

  it('never makes the caller wait or fail, keeps the openings of a failed write and writes them once', async () => {
    const { counter, written, execute, warn } = build();
    execute.mockRejectedValueOnce(new Error('no connection'));
    expect(counter.record(A, 'qr')).toBeUndefined();
    await counter.writeNow();
    expect(warn).toHaveBeenCalledTimes(1);
    counter.record(A, 'qr');
    await counter.writeNow();
    await counter.writeNow();
    expect(written).toEqual([[[A, '2026-12-28', 'qr', 2]]]);
  });

  it('keeps an opening that arrives while a write runs for the next one', async () => {
    let release = (): void => undefined;
    const { counter, written, execute } = build();
    execute.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve([]))));
    counter.record(A, 'qr');
    const first = counter.writeNow();
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    counter.record(A, 'qr');
    release();
    await first;
    await counter.writeNow();
    expect(written).toEqual([[[A, '2026-12-28', 'qr', 1]]]);
  });

  it('writes what is left when the server stops', async () => {
    const { counter, written } = build();
    counter.record(A, 'direct');
    await counter.close();
    expect(written).toEqual([[[A, '2026-12-28', 'direct', 1]]]);
  });

  it('holds no more than its bound and reports what it dropped', async () => {
    const { counter, written, warn } = build({ maxPending: 1 });
    counter.record(A, 'qr');
    counter.record(B, 'qr');
    counter.record(A, 'qr');
    await counter.close();
    expect(written).toEqual([[[A, '2026-12-28', 'qr', 2]]]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ dropped: 1 }), expect.any(String));
  });

  it('writes many files in several statements, each once', async () => {
    const { counter, written } = build();
    for (let i = 0; i < 1_201; i += 1) counter.record(`${String(i).padStart(8, '0')}-2d4a-4b6c-8e9f-1a2b3c4d5e6f`, 'qr');
    await counter.close();
    expect(written.map((rows) => rows.length)).toEqual([500, 500, 201]);
    expect(new Set(written.flat().map((row) => row[0])).size).toBe(1_201);
  });
});

describe('the reporting day', () => {
  it('falls back to UTC without analytics, and does not touch its port', async () => {
    const timeZone = vi.fn(async () => 'Europe/Warsaw');
    expect(await reportingTimeZoneOf({ present: () => false, port: { timeZone } })()).toBe('UTC');
    expect(timeZone).not.toHaveBeenCalled();
    expect(await reportingTimeZoneOf({ present: () => true, port: { timeZone } })()).toBe('Europe/Warsaw');
  });

  it('names days across a month and a clock change', () => {
    expect(dayIn('America/New_York', new Date('2026-03-01T03:00:00Z'))).toBe('2026-02-28');
    expect(daysEndingWith('2026-03-01', 3)).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']);
  });
});
