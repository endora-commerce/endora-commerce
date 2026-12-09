import { Queue, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { ModuleDisabledError, enterSystemScope } from '@endora-commerce/platform/kernel';
import type {
  PasswordResetDelivery,
  PasswordResetRequestJob,
  PasswordResetThrottledJob,
} from '../services/password-reset-delivery.js';

/**
 * The self-service password-reset requests, served from a queue (issue #1422,
 * Constitution X; `returns`' `returns-notifications-worker.ts` is the model).
 *
 * **A job carries the request, never a credential**: `{ normalizedEmail,
 * salesChannelId, language, origin }`, queued for every address that passed the
 * throttle, known or not. The consumer looks the address up, mints the token and
 * sends the link ({@link PasswordResetDelivery}); the token and the link never
 * enter Redis. Five attempts with exponential backoff from 10 s. The job's
 * progress records that the e-mail went out, so a job taken again after that —
 * a stalled job — sends nothing a second time.
 *
 * **What a job leaves behind is bounded**: the processor stores no result, a
 * finished job leaves Redis after an hour once completed and a day once failed
 * (and by count before that), and the worker is attached with
 * {@link PASSWORD_RESET_WORKER_OPTIONS}, so the platform's lifecycle log lines
 * name a job without the address it carries. A job that meets a switched-off
 * module (`ModuleDisabledError`, `customer_accounts` say) fails for good rather
 * than going through its retries.
 *
 * **A `throttled` job** (owner ruling of 2026-12-09) is what a request the
 * throttle refused queues: `{ normalizedEmail, retryAfterSeconds }`, at most one
 * per address per delay (`PasswordResetThrottleNotices`). The consumer writes the
 * `customer_account.authentication_throttled` audit entry when an account has
 * the address ({@link PasswordResetDelivery.recordThrottled}).
 *
 * Runs in the existing worker process like every module consumer, through
 * `ctx.worker`. A composition without queues (`moduleQueueRedis` undefined — the
 * shared test server) enqueues nothing and builds no consumer; its tests drive
 * {@link passwordResetRequestProcessor} directly.
 */

export const PASSWORD_RESET_REQUEST_QUEUE = 'organizations.password_reset.request';
export const PASSWORD_RESET_REQUEST_JOB = 'request';
export const PASSWORD_RESET_THROTTLED_JOB = 'throttled';

export type { PasswordResetRequestJob, PasswordResetThrottledJob } from '../services/password-reset-delivery.js';

/** What a job of this queue carries, by its name. */
export type PasswordResetQueueJob = PasswordResetRequestJob | PasswordResetThrottledJob;

const SCOPE_REASON = 'organizations: look up the address of a password-reset request and send the link or record the refusal';

const JOB_ATTEMPTS = 5;
const JOB_BACKOFF = { type: 'exponential', delay: 10_000 } as const;
/** Seconds a completed job is kept: long enough to see the queue drain. */
const KEEP_COMPLETED_SECONDS = 60 * 60;
/** Seconds a failed job is kept: long enough for whoever looks at the queue. */
const KEEP_FAILED_SECONDS = 24 * 60 * 60;

/**
 * What the consumer is attached with (`ctx.worker`'s options, the host adds its
 * logger): every job carries an e-mail address, so the lifecycle log lines leave
 * the job's data out.
 */
export const PASSWORD_RESET_WORKER_OPTIONS = { logJobData: false } as const;

export interface PasswordResetRequestProducer {
  /** Queue one request. Answers whether a job was enqueued. */
  enqueue(job: PasswordResetRequestJob): Promise<boolean>;
  /** Queue one refusal. The caller claims it first: at most one per address per delay. */
  enqueueThrottled(job: PasswordResetThrottledJob): Promise<boolean>;
  close(): Promise<void>;
}

/** The producing side; the queue is built on first use, so a process that never takes a request opens nothing. */
export function createPasswordResetRequestProducer(redis: Redis | undefined, prefix?: string): PasswordResetRequestProducer {
  let queue: Queue<PasswordResetQueueJob> | undefined;
  const open = (connection: Redis): Queue<PasswordResetQueueJob> =>
    (queue ??= new Queue<PasswordResetQueueJob>(PASSWORD_RESET_REQUEST_QUEUE, {
      connection,
      ...(prefix !== undefined ? { prefix } : {}),
      // A served request is worth nothing; a failed one is kept a while for whoever looks at the queue.
      // Both by age as well as by count: a job carries an address, and a quiet queue must not keep it.
      defaultJobOptions: {
        removeOnComplete: { age: KEEP_COMPLETED_SECONDS, count: 100 },
        removeOnFail: { age: KEEP_FAILED_SECONDS, count: 500 },
        attempts: JOB_ATTEMPTS,
        backoff: JOB_BACKOFF,
      },
    }));
  return {
    async enqueue(job) {
      if (redis === undefined) return false;
      // The four fields by name, so nothing else a caller holds can ride along.
      await open(redis).add(PASSWORD_RESET_REQUEST_JOB, {
        normalizedEmail: job.normalizedEmail,
        salesChannelId: job.salesChannelId,
        language: job.language,
        origin: job.origin,
      });
      return true;
    },
    async enqueueThrottled(job) {
      if (redis === undefined) return false;
      await open(redis).add(PASSWORD_RESET_THROTTLED_JOB, {
        normalizedEmail: job.normalizedEmail,
        retryAfterSeconds: job.retryAfterSeconds,
      });
      return true;
    },
    async close() {
      await queue?.close();
      queue = undefined;
    },
  };
}

/** The part of a BullMQ job the processor reads and writes. */
export interface PasswordResetRequestJobLike {
  readonly name: string;
  readonly data: PasswordResetQueueJob;
  readonly progress: unknown;
  updateProgress(progress: object): Promise<void>;
}

function alreadySent(progress: unknown): boolean {
  return typeof progress === 'object' && progress !== null && (progress as { sent?: unknown }).sent === true;
}

/**
 * One job. Answers nothing: BullMQ would store a result beside the address.
 * A switched-off module is not a failure a retry can mend, so it fails the job
 * for good; every other failure is left to the retries.
 */
async function runJob(
  delivery: Pick<PasswordResetDelivery, 'deliver' | 'recordThrottled'>,
  job: PasswordResetRequestJobLike,
): Promise<void> {
  try {
    if (job.name === PASSWORD_RESET_THROTTLED_JOB) {
      await delivery.recordThrottled(job.data as PasswordResetThrottledJob);
      return;
    }
    await delivery.deliver(job.data as PasswordResetRequestJob, {
      alreadySent: alreadySent(job.progress),
      recordSent: () => job.updateProgress({ sent: true }),
    });
  } catch (err) {
    if (err instanceof ModuleDisabledError) throw new UnrecoverableError(err.message);
    throw err;
  }
}

/**
 * What the consumer runs for one job, inside the system scope — there is no
 * request behind a job, and the account is looked up by address whoever owns it.
 * Registered in the container as `organizationsPasswordResetProcessor`, which is
 * how a test drives the job the harness never consumes.
 */
export function passwordResetRequestProcessor(
  delivery: Pick<PasswordResetDelivery, 'deliver' | 'recordThrottled'>,
): (job: PasswordResetRequestJobLike) => Promise<void> {
  return (job) => enterSystemScope(SCOPE_REASON, () => runJob(delivery, job));
}

/**
 * Build and attach the consumer — where the host says this process runs one
 * (`processRunsWorkers`) **and** offers a connection. `attach` is `ctx.worker`,
 * which stops it with the module and puts a job taken while the module is off
 * back on the queue; it is handed {@link PASSWORD_RESET_WORKER_OPTIONS} to pass
 * on. Answers whether a consumer was started.
 */
export function startPasswordResetRequests(input: {
  readonly delivery: Pick<PasswordResetDelivery, 'deliver' | 'recordThrottled'>;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (
    worker: Worker<PasswordResetQueueJob>,
    options: typeof PASSWORD_RESET_WORKER_OPTIONS,
  ) => void;
  readonly queuePrefix?: string;
}): boolean {
  const { processRunsWorkers, moduleQueueRedis, queuePrefix } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  input.attach(
    new Worker<PasswordResetQueueJob>(
      PASSWORD_RESET_REQUEST_QUEUE,
      // The scope is entered at the site BullMQ invokes.
      (job) => enterSystemScope(SCOPE_REASON, () => runJob(input.delivery, job)),
      {
        connection: moduleQueueRedis,
        // A few requests at a time: each is one lookup and one SMTP call, mostly waiting.
        concurrency: 4,
        ...(queuePrefix !== undefined ? { prefix: queuePrefix } : {}),
      },
    ),
    PASSWORD_RESET_WORKER_OPTIONS,
  );
  return true;
}
