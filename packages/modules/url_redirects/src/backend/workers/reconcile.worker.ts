import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { UrlAddressSource } from '@endora-commerce/contracts';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { PENDING_ALL, pendingChannel, type AddressReconcileService, type ReconcileState } from '../services/address-reconcile.js';

/**
 * `url_redirects.reconcile` (`specs/213-url-redirects/` research R-8, T089; Constitution X) — the
 * automatic redirects' queue:
 *
 * - `drain` — one de-duplicated job per entity type, 2 s after a change event, which drains
 *   `url_redirects:reconcile-pending:<type>`. An event arriving while the job waits or runs adds
 *   to the set instead of being dropped (`keepLastIfActive` queues one more after a running job);
 *   ids a killed job left there are drained by the next one (re-review S4).
 * - `periodic` — every 15 minutes, every tracking source on every active channel: the guarantee
 *   that a lost event is repaired within one interval.
 *
 * Consumed where the host runs workers, through `ctx.worker`, which pauses it while the module is
 * off and leaves its jobs waiting. One job at a time per process; two processes' reconciles of one
 * type wait on each other on the type's lock.
 */

export const URL_REDIRECTS_RECONCILE_QUEUE = 'url_redirects.reconcile';
export const RECONCILE_DRAIN_JOB = 'drain';
export const RECONCILE_PERIODIC_JOB = 'periodic';
/** How long a change event's job waits, so a burst of saves lands under one drain. */
export const RECONCILE_DELAY_MS = 2_000;
/** How long a page deferred by a change in bulk waits before its drain. */
export const RECONCILE_RETRY_DELAY_MS = 30_000;
/** The periodic pass (research R-8: 15 minutes; lengthened, not dropped, if a pass outgrows it). */
export const RECONCILE_EVERY_MS = 15 * 60 * 1_000;
const PERIODIC_SCHEDULER_ID = 'url_redirects.reconcile.periodic';
const RECONCILE_SCOPE_REASON = 'url_redirects: reconcile tracked storefront addresses into automatic redirects';

export interface ReconcileJobData {
  readonly entityType?: string;
}

/** The queue as the scheduler uses it: BullMQ's `Queue`, or a test's recording stand-in. */
export interface ReconcileQueue {
  add(name: string, data: ReconcileJobData, options: Record<string, unknown>): Promise<unknown>;
  upsertJobScheduler(id: string, repeat: { every: number }, template: { name: string; data: ReconcileJobData }): Promise<unknown>;
  close(): Promise<void>;
}

export function createReconcileQueue(connection: Redis): ReconcileQueue {
  return new Queue<ReconcileJobData>(URL_REDIRECTS_RECONCILE_QUEUE, {
    connection,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: { count: 100 }, attempts: 5, backoff: { type: 'exponential', delay: 5_000 } },
  }) as unknown as ReconcileQueue;
}

/**
 * What a change event puts in the type's pending set (T089a): the ids the owner's own source reads
 * from the event's payload — this module never reads an owner's payload (principle I). `[]`: the
 * event cannot move an address. A channel: every entity on it. {@link PENDING_ALL}, which drains the whole type, for a source
 * without `changedIds`, one that answers `'*'`, and one whose answer is none of these.
 */
export function pendingMembers(source: UrlAddressSource, event: string, payload: unknown): readonly string[] {
  if (source.changedIds === undefined) return [PENDING_ALL];
  let answer: unknown;
  try {
    answer = source.changedIds(event, payload);
  } catch {
    return [PENDING_ALL];
  }
  const channelId = typeof answer === 'object' && answer !== null ? (answer as { readonly channelId?: unknown }).channelId : undefined;
  if (typeof channelId === 'string' && channelId !== '') return [pendingChannel(channelId)];
  if (!Array.isArray(answer) || !answer.every((id): id is string => typeof id === 'string')) return [PENDING_ALL];
  return [...new Set(answer)];
}

/**
 * The fast path's producer: a change event of a tracking source puts the ids it may have moved in
 * the type's pending set ({@link pendingMembers}) and asks for the type's drain. A change that
 * names no id queues nothing.
 */
export class ReconcileScheduler {
  constructor(
    private readonly deps: {
      readonly queue: () => ReconcileQueue | null;
      readonly state: ReconcileState;
      readonly log: { warn(obj: object, msg: string): void };
    },
  ) {}

  /** A change event of the type: the periodic pass repairs whatever this fails to queue. */
  async changed(entityType: string, ids: readonly string[] = [PENDING_ALL]): Promise<void> {
    if (ids.length === 0) return;
    try {
      await this.deps.state.addPending(entityType, ids);
      await this.enqueue(entityType, RECONCILE_DELAY_MS);
    } catch (err) {
      this.deps.log.warn({ err, entityType }, 'url_redirects: an automatic-redirect reconcile could not be queued; the periodic pass repairs it');
    }
  }

  /** A deferred page's drain, a little later. */
  async retry(entityType: string): Promise<void> {
    await this.enqueue(entityType, RECONCILE_RETRY_DELAY_MS);
  }

  private async enqueue(entityType: string, delay: number): Promise<void> {
    const queue = this.deps.queue();
    if (queue === null) return;
    await queue.add(RECONCILE_DRAIN_JOB, { entityType }, { delay, deduplication: { id: `reconcile:${entityType}`, keepLastIfActive: true } });
  }
}

/**
 * Runs one reconcile job: the periodic pass or a type's drain. The pass first asks again for the
 * compiles that failed for good (T150), so a channel does not wait for its next change.
 */
export async function runReconcileJob(
  service: Pick<AddressReconcileService, 'periodic' | 'drain'>,
  job: { name: string; data: ReconcileJobData },
  retryFailedCompiles: () => Promise<void>,
): Promise<unknown> {
  if (job.name === RECONCILE_PERIODIC_JOB) {
    await retryFailedCompiles();
    return service.periodic();
  }
  if (job.name === RECONCILE_DRAIN_JOB && typeof job.data.entityType === 'string') return service.drain(job.data.entityType);
  return undefined;
}

/** The consumer and the periodic schedule, where this process runs workers. */
export async function startReconcileWorker(input: {
  readonly connection: Redis;
  readonly queue: ReconcileQueue;
  readonly run: (job: { name: string; data: ReconcileJobData }) => Promise<unknown>;
  readonly attach: (worker: Worker<ReconcileJobData>) => void;
  readonly log: { error(obj: object, msg: string): void };
  /** BullMQ's key prefix; a test's own, so a shared Redis keeps runs apart. */
  readonly prefix?: string;
}): Promise<void> {
  // A job runs with no caller: the scope is opened here, on the platform-global rules it writes.
  const worker = new Worker<ReconcileJobData>(URL_REDIRECTS_RECONCILE_QUEUE, (job) => enterSystemScope(RECONCILE_SCOPE_REASON, () => input.run(job)), {
    connection: input.connection,
    concurrency: 1,
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
  });
  worker.on('failed', (job, err) => {
    input.log.error({ err, job: job?.name, entityType: job?.data.entityType }, 'url_redirects: an automatic-redirect reconcile failed; it is retried, and the periodic pass repairs it');
  });
  input.attach(worker);
  await input.queue.upsertJobScheduler(PERIODIC_SCHEDULER_ID, { every: RECONCILE_EVERY_MS }, { name: RECONCILE_PERIODIC_JOB, data: {} });
}
