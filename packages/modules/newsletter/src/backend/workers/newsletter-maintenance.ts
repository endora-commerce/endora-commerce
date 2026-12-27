import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';

/**
 * The `newsletter.maintenance` clock (`specs/196-newsletter-consents/`
 * research R-10, Constitution X) — the `forms-maintenance` shape.
 *
 * **BullMQ is the clock and nothing more.** One module-wide Job Scheduler fires
 * once a day and its job carries no data: what is due is read from the tables
 * on every tick, so a flushed Redis loses a tick and never an erasure. The
 * erasure reconciliation catches subscribers of customer accounts that were
 * anonymised — or no longer resolve — while the newsletter was off (FR-029).
 * Send-time cleanup is a separate pass, so neither pass depends on the other's
 * work. Both are idempotent across worker processes.
 */

export const NEWSLETTER_MAINTENANCE_QUEUE = 'newsletter.maintenance';
export const NEWSLETTER_MAINTENANCE_SCHEDULER_ID = NEWSLETTER_MAINTENANCE_QUEUE;
/** Once a day. */
export const NEWSLETTER_MAINTENANCE_EVERY_MS = 24 * 60 * 60_000;

export const NEWSLETTER_ERASURE_SCOPE_REASON =
  'newsletter: erase the subscribers of anonymised customer accounts';
export const NEWSLETTER_SEND_CLEANUP_SCOPE_REASON = 'newsletter: clear expired confirmation send times';

export type NewsletterMaintenanceJobData = Record<string, never>;

interface NewsletterMaintenancePass {
  /** A yes-or-no probe outside any scope. */
  hasWork(): Promise<boolean>;
  /** One pass inside its own system scope. */
  reconcile(): Promise<unknown>;
}

export interface NewsletterMaintenanceJobDeps {
  /** Whether this module is present — the platform's one answer, on both axes. */
  readonly isPresent: () => boolean;
  readonly erasure: NewsletterMaintenancePass;
  readonly cleanup: NewsletterMaintenancePass;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

/**
 * One tick. Presence is checked before each pass (Constitution XVII), then its
 * probe outside any scope; an unanswerable probe counts as work. Only work
 * enters the pass's system scope, so an idle installation writes no
 * `tenant.escape_hatch` audit row. A failed pass is logged for the next tick
 * to retry, except when a module is switched off underneath it.
 */
export async function runNewsletterMaintenanceJob(deps: NewsletterMaintenanceJobDeps): Promise<void> {
  const passes = [
    { service: deps.erasure, reason: NEWSLETTER_ERASURE_SCOPE_REASON },
    { service: deps.cleanup, reason: NEWSLETTER_SEND_CLEANUP_SCOPE_REASON },
  ];
  for (const { service, reason } of passes) {
    if (!deps.isPresent()) return;
    let hasWork = true;
    try {
      hasWork = await service.hasWork();
    } catch (error) {
      rethrowIfModuleDisabled(error);
      hasWork = true;
    }
    if (!hasWork) continue;
    try {
      // There is no request behind a tick, and each pass is platform-wide by design.
      await enterSystemScope(reason, () => service.reconcile());
    } catch (error) {
      rethrowIfModuleDisabled(error);
      deps.log.warn(
        { pass: reason, error: error instanceof Error ? error.message : String(error) },
        'newsletter: a maintenance pass failed; the next tick retries',
      );
    }
  }
}

export function createNewsletterMaintenanceQueue(redis: Redis): Queue<NewsletterMaintenanceJobData> {
  return new Queue<NewsletterMaintenanceJobData>(NEWSLETTER_MAINTENANCE_QUEUE, {
    connection: redis,
    // A tick is worth nothing once it has run: a short tail, and no history beyond it.
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
}

/**
 * Build and start the consumer — where the host says this process runs one
 * **and** offers a connection. The shared test server says neither, builds
 * nothing, and its tests drive {@link runNewsletterMaintenanceJob} or the
 * erasure service directly.
 *
 * `attach` is the platform's worker seam — `ctx.worker` — which stops the
 * consumer with the module; `onClose` registers the queue's own shutdown.
 * Installing the schedule is idempotent by scheduler id, so safe on every boot
 * of every worker process. Answers whether a consumer was started.
 */
export async function startNewsletterMaintenance(input: {
  readonly deps: NewsletterMaintenanceJobDeps;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker<NewsletterMaintenanceJobData>) => void;
  readonly onClose: (close: () => Promise<void>) => void;
}): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  const queue = createNewsletterMaintenanceQueue(moduleQueueRedis);
  input.onClose(async () => {
    await queue.close();
  });
  input.attach(
    // One tick at a time per process: a second concurrent pass would only find the first's work done.
    new Worker<NewsletterMaintenanceJobData>(NEWSLETTER_MAINTENANCE_QUEUE, () => runNewsletterMaintenanceJob(input.deps), {
      connection: moduleQueueRedis,
      concurrency: 1,
    }),
  );
  await queue.upsertJobScheduler(
    NEWSLETTER_MAINTENANCE_SCHEDULER_ID,
    { every: NEWSLETTER_MAINTENANCE_EVERY_MS },
    { name: 'tick', data: {} },
  );
  return true;
}
