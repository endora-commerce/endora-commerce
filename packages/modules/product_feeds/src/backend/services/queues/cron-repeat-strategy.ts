import { defaultRepeatStrategy, type RepeatStrategy } from 'bullmq';
import type { ProductFeed } from '../../entities/product-feed.entity.js';
import { isValidCronExpression } from '../cron-expression.js';

/**
 * When a scheduled job is due again, asked as it is taken from the queue. For
 * the workers whose schedule an operator writes: the feeds and the taxonomy check.
 *
 * A scheduler an older release left behind can hold a schedule BullMQ no longer
 * reads (issue #3486). BullMQ's own answer is a throw, which drops the job
 * without running it and puts it back in the queue for good. "Never again" lets
 * the job run once and end; the reconcile at the start removes or replaces the
 * scheduler.
 */
export const cronRepeatStrategy: RepeatStrategy = (millis, opts) =>
  opts.pattern !== undefined && !isValidCronExpression(opts.pattern)
    ? undefined
    : defaultRepeatStrategy(millis, opts);

/**
 * When a feed is due next, by the strategy its queue uses. Asked each time a
 * feed is read, so that the answer cannot be a time that has passed (issue
 * #3488). `null` for a feed that is not generated on a schedule.
 */
export function nextRunOf(
  feed: Pick<ProductFeed, 'enabled' | 'scheduleCron' | 'scheduleTimezone'>,
  now: Date = new Date(),
): Date | null {
  const { scheduleCron: pattern, scheduleTimezone: tz } = feed;
  if (!feed.enabled || !pattern || !tz || !isValidCronExpression(pattern)) return null;
  const next = defaultRepeatStrategy(now.getTime(), { pattern, tz });
  return next === undefined ? null : new Date(next);
}
