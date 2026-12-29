import { describe, expect, it } from 'vitest';
import { earlyRunPlan, type EarlyRunFeed } from './early-run-plan.js';

const NOW = new Date('2026-12-28T12:02:00Z');
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000);
const ahead = (minutes: number): Date => ago(-minutes);

const feed = (over: Partial<EarlyRunFeed> = {}): EarlyRunFeed => ({
  enabled: true,
  earlyRunOnChange: true,
  changeWaitingSince: ago(6),
  changeLastAt: ago(6),
  earlyRunStartedAt: null,
  scheduleCron: null,
  scheduleTimezone: null,
  ...over,
});

describe('when a feed runs early (issue #439)', () => {
  it('runs once five minutes pass without another change', () => {
    expect(earlyRunPlan(feed(), null, NOW)).toEqual({ since: ago(6), runsAt: NOW, by: 'early' });
    expect(earlyRunPlan(feed({ changeLastAt: ago(2) }), null, NOW)?.runsAt).toEqual(ahead(3));
  });

  it('does not wait longer than thirty minutes for changes that keep coming', () => {
    expect(earlyRunPlan(feed({ changeWaitingSince: ago(29), changeLastAt: NOW }), null, NOW)?.runsAt).toEqual(ahead(1));
    expect(earlyRunPlan(feed({ changeWaitingSince: ago(31), changeLastAt: NOW }), null, NOW)?.runsAt).toEqual(NOW);
  });

  it('keeps an hour between two early runs, or ten times the last run when that is more', () => {
    const waiting = feed({ earlyRunStartedAt: ago(20) });
    expect(earlyRunPlan(waiting, null, NOW)?.runsAt).toEqual(ahead(40));
    expect(earlyRunPlan(waiting, 5 * 60_000, NOW)?.runsAt).toEqual(ahead(40));
    expect(earlyRunPlan(waiting, 9 * 60_000, NOW)?.runsAt).toEqual(ahead(70));
  });

  it('leaves the change to the schedule when that is due within thirty minutes of the early run', () => {
    const at = (cron: string): Partial<EarlyRunFeed> => ({ scheduleCron: cron, scheduleTimezone: 'UTC' });
    expect(earlyRunPlan(feed(at('30 12 * * *')), null, NOW)).toEqual({
      since: ago(6),
      runsAt: new Date('2026-12-28T12:30:00Z'),
      by: 'scheduled',
    });
    expect(earlyRunPlan(feed(at('40 12 * * *')), null, NOW)).toMatchObject({ runsAt: NOW, by: 'early' });
    // An early run that has to wait can be overtaken by the schedule.
    expect(earlyRunPlan(feed({ ...at('40 12 * * *'), earlyRunStartedAt: ago(20) }), null, NOW)?.by).toBe('scheduled');
  });

  it('plans nothing for a disabled feed, a feed without the switch, or a feed nothing waits for', () => {
    expect(earlyRunPlan(feed({ enabled: false }), null, NOW)).toBeNull();
    expect(earlyRunPlan(feed({ earlyRunOnChange: false }), null, NOW)).toBeNull();
    expect(earlyRunPlan(feed({ changeWaitingSince: null }), null, NOW)).toBeNull();
  });
});
