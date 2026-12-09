import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import type {
  PasswordResetDelivery,
  PasswordResetDeliveryOutcome,
  PasswordResetRequestJob,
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
 * Runs in the existing worker process like every module consumer, through
 * `ctx.worker`. A composition without queues (`moduleQueueRedis` undefined — the
 * shared test server) enqueues nothing and builds no consumer; its tests drive
 * {@link passwordResetRequestProcessor} directly.
 */

export const PASSWORD_RESET_REQUEST_QUEUE = 'organizations.password_reset.request';
export const PASSWORD_RESET_REQUEST_JOB = 'request';

export type { PasswordResetRequestJob } from '../services/password-reset-delivery.js';

const SCOPE_REASON = 'organizations: look up the address of a password-reset request and send the link';

const JOB_ATTEMPTS = 5;
const JOB_BACKOFF = { type: 'exponential', delay: 10_000 } as const;

export interface PasswordResetRequestProducer {
  /** Queue one request. Answers whether a job was enqueued. */
  enqueue(job: PasswordResetRequestJob): Promise<boolean>;
  close(): Promise<void>;
}

/** The producing side; the queue is built on first use, so a process that never takes a request opens nothing. */
export function createPasswordResetRequestProducer(redis: Redis | undefined, prefix?: string): PasswordResetRequestProducer {
  let queue: Queue<PasswordResetRequestJob> | undefined;
  const open = (connection: Redis): Queue<PasswordResetRequestJob> =>
    (queue ??= new Queue<PasswordResetRequestJob>(PASSWORD_RESET_REQUEST_QUEUE, {
      connection,
      ...(prefix !== undefined ? { prefix } : {}),
      // A served request is worth nothing; a failed one is kept a while for whoever looks at the queue.
      defaultJobOptions: {
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 500 },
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
    async close() {
      await queue?.close();
      queue = undefined;
    },
  };
}

/** The part of a BullMQ job the processor reads and writes. */
export interface PasswordResetRequestJobLike {
  readonly data: PasswordResetRequestJob;
  readonly progress: unknown;
  updateProgress(progress: object): Promise<void>;
}

function alreadySent(progress: unknown): boolean {
  return typeof progress === 'object' && progress !== null && (progress as { sent?: unknown }).sent === true;
}

function runJob(
  delivery: Pick<PasswordResetDelivery, 'deliver'>,
  job: PasswordResetRequestJobLike,
): Promise<PasswordResetDeliveryOutcome> {
  return delivery.deliver(job.data, {
    alreadySent: alreadySent(job.progress),
    recordSent: () => job.updateProgress({ sent: true }),
  });
}

/**
 * What the consumer runs for one job, inside the system scope — there is no
 * request behind a job, and the account is looked up by address whoever owns it.
 * Registered in the container as `organizationsPasswordResetProcessor`, which is
 * how a test drives the job the harness never consumes.
 */
export function passwordResetRequestProcessor(
  delivery: Pick<PasswordResetDelivery, 'deliver'>,
): (job: PasswordResetRequestJobLike) => Promise<PasswordResetDeliveryOutcome> {
  return (job) => enterSystemScope(SCOPE_REASON, () => runJob(delivery, job));
}

/**
 * Build and attach the consumer — where the host says this process runs one
 * (`processRunsWorkers`) **and** offers a connection. `attach` is `ctx.worker`,
 * which stops it with the module and puts a job taken while the module is off
 * back on the queue. Answers whether a consumer was started.
 */
export function startPasswordResetRequests(input: {
  readonly delivery: Pick<PasswordResetDelivery, 'deliver'>;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker<PasswordResetRequestJob>) => void;
  readonly queuePrefix?: string;
}): boolean {
  const { processRunsWorkers, moduleQueueRedis, queuePrefix } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  input.attach(
    new Worker<PasswordResetRequestJob>(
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
  );
  return true;
}
