import type { ProductFeed } from '../entities/product-feed.entity.js';
import { nextRunOf } from './queues/cron-repeat-strategy.js';

/**
 * When a feed runs early for the changes that wait for it (issue #439).
 *
 * One rule with two readers: the five-minute tick, which starts the run, and the
 * feed's page, which says when it starts at the earliest. So the page cannot
 * promise a time the tick does not keep.
 */

const MINUTE_MS = 60_000;

/** No further change for this long and the burst counts as over. */
export const EARLY_RUN_QUIET_MS = 5 * MINUTE_MS;
/** Changes that keep coming do not hold the run back for longer than this. */
export const EARLY_RUN_MAX_WAIT_MS = 30 * MINUTE_MS;
/** The least time between the starts of two early runs of one feed. */
export const EARLY_RUN_MIN_INTERVAL_MS = 60 * MINUTE_MS;
/** A feed that takes long to build waits this many times its last run instead, when that is more. */
export const EARLY_RUN_DURATION_FACTOR = 10;
/** A scheduled run due within this time brings the changes, so none is started before it. */
export const EARLY_RUN_SCHEDULE_MARGIN_MS = 30 * MINUTE_MS;

export type EarlyRunFeed = Pick<
  ProductFeed,
  | 'enabled'
  | 'earlyRunOnChange'
  | 'changeWaitingSince'
  | 'changeLastAt'
  | 'earlyRunStartedAt'
  | 'scheduleCron'
  | 'scheduleTimezone'
>;

export interface EarlyRunPlan {
  /** When the first change that still waits was recorded. */
  since: Date;
  /** The earliest time of the run that brings the changes. */
  runsAt: Date;
  /** `scheduled` when the feed's own schedule comes first or soon after. */
  by: 'early' | 'scheduled';
}

/** `null` when nothing waits, or when the feed is off or does not run early. */
export function earlyRunPlan(feed: EarlyRunFeed, lastRunDurationMs: number | null, now: Date = new Date()): EarlyRunPlan | null {
  const since = feed.changeWaitingSince;
  if (!feed.enabled || !feed.earlyRunOnChange || !since) return null;

  const quietAt = (feed.changeLastAt ?? since).getTime() + EARLY_RUN_QUIET_MS;
  const burstOver = Math.min(quietAt, since.getTime() + EARLY_RUN_MAX_WAIT_MS);
  const interval = Math.max(EARLY_RUN_MIN_INTERVAL_MS, EARLY_RUN_DURATION_FACTOR * (lastRunDurationMs ?? 0));
  const allowedAt = feed.earlyRunStartedAt ? feed.earlyRunStartedAt.getTime() + interval : 0;
  const at = Math.max(now.getTime(), burstOver, allowedAt);

  const scheduled = nextRunOf(feed, now);
  if (scheduled && scheduled.getTime() - at <= EARLY_RUN_SCHEDULE_MARGIN_MS) {
    return { since, runsAt: scheduled, by: 'scheduled' };
  }
  return { since, runsAt: new Date(at), by: 'early' };
}
