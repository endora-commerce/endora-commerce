import { describe, expect, it, vi } from 'vitest';
import { OpportunityStallMarks } from './opportunity-stall-marks.js';

/**
 * `specs/224-crm-stalled-opportunities/` FR-030 – FR-032 — the marks a summary carries and the
 * filters the list and the board take, all read through the one definition.
 */
function harness(options: { timeZone?: string; now?: string; quoteLedOn?: boolean; rows?: unknown[] } = {}) {
  const execute = vi.fn(async (_sql: string, _params: unknown[]) => options.rows ?? []);
  const em = { execute };
  const marks = new OpportunityStallMarks({
    reportingTimeZone: async () => options.timeZone ?? 'UTC',
    quoteLedOn: async () => options.quoteLedOn ?? false,
    now: () => new Date(options.now ?? '2026-12-27T10:00:00.000Z'),
  });
  return { marks, em, execute };
}

describe('OpportunityStallMarks.marks', () => {
  it('reads the marks of a whole page in one statement, never one per row', async () => {
    const { marks, em, execute } = harness({
      rows: [
        {
          id: 'a',
          entered_at: new Date('2026-12-01T10:00:00.000Z'),
          stall_threshold_days: 7,
          stalled: true,
          overdue: false,
        },
        { id: 'b', entered_at: new Date('2026-12-26T10:00:00.000Z'), stall_threshold_days: 7, stalled: false, overdue: true },
        { id: 'c', entered_at: null, stall_threshold_days: null, stalled: null, overdue: false },
      ],
    });
    const found = await marks.marks(em as never, ['a', 'b', 'c']);
    expect(execute).toHaveBeenCalledTimes(1);
    const [sql, params] = execute.mock.calls[0]!;
    expect(sql).toContain('where o."id" in (?, ?, ?)');
    expect(params).toEqual(expect.arrayContaining(['a', 'b', 'c']));
    expect(found.get('a')).toEqual({
      stall: {
        enteredAt: '2026-12-01T10:00:00.000Z',
        thresholdDays: 7,
        stalledSince: '2026-12-08T10:00:00.000Z',
      },
    });
    expect(found.get('b')).toEqual({ overdue: true });
    expect(found.get('c')).toEqual({});
  });

  it('asks nothing for an empty page', async () => {
    const { marks, em, execute } = harness();
    expect((await marks.marks(em as never, [])).size).toBe(0);
    expect(execute).not.toHaveBeenCalled();
  });

  it('counts "today" for overdue in the reporting time zone', async () => {
    // 23:30 UTC on the 26th: still the 26th in UTC, already the 27th in Kiritimati (UTC+14) —
    // so a close date of the 26th is overdue there and not in UTC.
    for (const [timeZone, today] of [
      ['UTC', '2026-12-26'],
      ['Pacific/Kiritimati', '2026-12-27'],
      ['America/Los_Angeles', '2026-12-26'],
    ] as const) {
      const { marks, em, execute } = harness({ timeZone, now: '2026-12-26T23:30:00.000Z' });
      await marks.marks(em as never, ['a']);
      expect(execute.mock.calls[0]![1], timeZone).toContain(today);
    }
  });

  it('applies the quote-led exclusion only while the mode is on', async () => {
    const off = harness({ quoteLedOn: false });
    await off.marks.marks(off.em as never, ['a']);
    expect(off.execute.mock.calls[0]![0]).not.toContain('crm_quote_trigger_outcomes');
    const on = harness({ quoteLedOn: true });
    await on.marks.marks(on.em as never, ['a']);
    expect(on.execute.mock.calls[0]![0]).toContain('crm_quote_trigger_outcomes');
  });
});

describe('OpportunityStallMarks.conditions', () => {
  it('turns stalled / overdue into id sub-selects: in for true, not in for false, nothing when absent', async () => {
    const { marks } = harness({ timeZone: 'Europe/Warsaw', now: '2026-12-26T23:30:00.000Z' });
    expect(await marks.conditions({})).toEqual([]);
    const both = await marks.conditions({ stalled: true, overdue: false });
    expect(both).toHaveLength(2);
    const text = JSON.stringify(both);
    expect(text).toContain('$in');
    expect(text).toContain('$nin');
  });
});
