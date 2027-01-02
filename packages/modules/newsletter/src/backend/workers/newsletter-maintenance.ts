import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type ErasurePassHandle } from '@endora-commerce/platform/kernel';

/**
 * The `newsletter.maintenance` clock (`specs/196-newsletter-consents/`
 * research R-10, Constitution X) — the `forms-maintenance` shape.
 *
 * **BullMQ is the clock and nothing more.** One module-wide Job Scheduler fires
 * once a day and its job carries no data: what is due is read from the tables
 * on every tick, so a flushed Redis loses a tick and never an erasure. Daily
 * passes are idempotent, so two worker processes ticking at once cost a little
 * work and change nothing:
 *
 * - the **erasure pass** (`ctx.erasurePass`): the subscribers of customer
 *   accounts that are anonymised, or have no record, and whose event nobody
 *   heard here (FR-029). The platform runs it while the newsletter is off;
 * - **confirmation-send cleanup**: timestamps older than the send window and
 *   signup proposals past their recorded confirmation-link expiry;
 * - the **erasure notices** (issue #3755): a notice whose job was lost is sent,
 *   and one left half finished loses its address;
 * - the **account links**: the subscribers whose address an account has
 *   verified, and which are not that account's yet. One run is bounded; what is
 *   left is a job of its own, which carries the id to go on from and runs this
 *   pass alone.
 */

export const NEWSLETTER_MAINTENANCE_QUEUE = 'newsletter.maintenance';
export const NEWSLETTER_MAINTENANCE_SCHEDULER_ID = NEWSLETTER_MAINTENANCE_QUEUE;
/** Once a day. */
export const NEWSLETTER_MAINTENANCE_EVERY_MS = 24 * 60 * 60_000;

export const NEWSLETTER_ERASURE_SCOPE_REASON =
  'newsletter: erase the subscribers of anonymised customer accounts';
export const NEWSLETTER_SEND_CLEANUP_SCOPE_REASON = 'newsletter: clear expired confirmation send times';

export const NEWSLETTER_NOTICE_SCOPE_REASON = 'newsletter: send the erasure notices whose job was lost';

export const NEWSLETTER_LINK_SCOPE_REASON = 'newsletter: link the subscribers of verified customer accounts';

/** Empty for a tick; the rest of a bounded run of the account links names the subscriber it goes on after. */
export interface NewsletterMaintenanceJobData {
  readonly linkAfter?: string;
}

interface NewsletterMaintenancePass {
  /** A yes-or-no probe outside any scope. */
  hasWork(): Promise<boolean>;
  /** One pass inside its own system scope. */
  reconcile(): Promise<unknown>;
}

export interface NewsletterMaintenanceJobDeps {
  /** Whether this module is present — the platform's one answer, on both axes. */
  readonly isPresent: () => boolean;
  /** `ctx.erasurePass`' handle: it asks presence, takes the pass's lock and logs what fails. */
  readonly erasure: Pick<ErasurePassHandle, 'runOnce'>;
  readonly cleanup: NewsletterMaintenancePass;
  /** Issue #3755 — the erasure notices; absent where a caller drives the other passes alone. */
  readonly notices?: NewsletterMaintenancePass;
  readonly links: {
    /** One bounded run from the subscriber after `after`; `next` is where the rest begins. */
    linkAll(after: string | null, isPresent: () => boolean): Promise<{ readonly next: string | null }>;
  };
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

/**
 * One job, with no request behind it; the passes are platform-wide by design.
 * Presence first (Constitution XVII): an off module asks its tables nothing.
 * Daily passes probe outside a scope and enter one only for work; an
 * unanswerable probe counts as work. A failed pass is logged for the next tick,
 * unless the module was switched off. Link continuation jobs skip the daily
 * passes.
 */
export async function runNewsletterMaintenanceJob(
  deps: NewsletterMaintenanceJobDeps,
  data: NewsletterMaintenanceJobData = {},
  continueLinks: (after: string) => Promise<unknown> = () => Promise.resolve(),
): Promise<void> {
  if (!deps.isPresent()) return;
  if (data.linkAfter === undefined) {
    await deps.erasure.runOnce();
    for (const { service, reason } of [
      { service: deps.cleanup, reason: NEWSLETTER_SEND_CLEANUP_SCOPE_REASON },
      ...(deps.notices ? [{ service: deps.notices, reason: NEWSLETTER_NOTICE_SCOPE_REASON }] : []),
    ]) {
      if (!deps.isPresent()) return;
      const hasWork = await mayHaveWork(service);
      if (!deps.isPresent()) return;
      if (hasWork) {
        await runPass(deps, reason, () => enterSystemScope(reason, () => service.reconcile()));
        if (!deps.isPresent()) return;
      }
    }
  }
  if (!deps.isPresent()) return;
  await runPass(deps, NEWSLETTER_LINK_SCOPE_REASON, () =>
    enterSystemScope(NEWSLETTER_LINK_SCOPE_REASON, async () => {
      const { next } = await deps.links.linkAll(data.linkAfter ?? null, deps.isPresent);
      if (next !== null && deps.isPresent()) await continueLinks(next);
    }),
  );
}

async function mayHaveWork(service: NewsletterMaintenancePass): Promise<boolean> {
  try {
    return await service.hasWork();
  } catch (error) {
    rethrowIfModuleDisabled(error);
    return true;
  }
}

async function runPass(deps: NewsletterMaintenanceJobDeps, reason: string, pass: () => Promise<unknown>): Promise<void> {
  try {
    await pass();
  } catch (error) {
    rethrowIfModuleDisabled(error);
    deps.log.warn(
      { pass: reason, error: error instanceof Error ? error.message : String(error) },
      'newsletter: a maintenance pass failed; the next tick retries',
    );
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
    new Worker<NewsletterMaintenanceJobData>(
      NEWSLETTER_MAINTENANCE_QUEUE,
      (job) => runNewsletterMaintenanceJob(input.deps, job.data, (linkAfter) => queue.add('links', { linkAfter })),
      { connection: moduleQueueRedis, concurrency: 1 },
    ),
  );
  await queue.upsertJobScheduler(
    NEWSLETTER_MAINTENANCE_SCHEDULER_ID,
    { every: NEWSLETTER_MAINTENANCE_EVERY_MS },
    { name: 'tick', data: {} },
  );
  return true;
}
