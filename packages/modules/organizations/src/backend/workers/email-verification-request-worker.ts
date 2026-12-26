import { Queue, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { ModuleDisabledError, enterSystemScope } from '@endora-commerce/platform/kernel';
import type { EmailVerificationDelivery, EmailVerificationJob } from '../services/email-verification-delivery.js';

/**
 * Issue #3174 — the verification e-mails, served from a queue (Constitution X;
 * `password-reset-request-worker.ts` is the model, and says why). A job carries
 * an account id, a channel id and a language, never a token, a link or an
 * address. Five attempts with exponential backoff from 10 s; the job's progress
 * records that the e-mail went out, so a stalled job taken again sends nothing
 * a second time.
 *
 * A composition without queues (`moduleQueueRedis` undefined — the shared test
 * server) enqueues nothing and builds no consumer; its tests drive
 * {@link emailVerificationProcessor} directly.
 */
export const EMAIL_VERIFICATION_REQUEST_QUEUE = 'organizations.email_verification.request';

const SCOPE_REASON = 'organizations: read the account of an e-mail verification request and send the link';

const JOB_OPTIONS = {
  removeOnComplete: { age: 60 * 60, count: 100 },
  removeOnFail: { age: 24 * 60 * 60, count: 500 },
  attempts: 5,
  backoff: { type: 'exponential', delay: 10_000 },
} as const;

export interface EmailVerificationRequestProducer {
  /** Queue one request. Answers whether a job was enqueued. */
  enqueue(job: EmailVerificationJob): Promise<boolean>;
  close(): Promise<void>;
}

/** The producing side; the queue is built on first use, so a process that never takes a request opens nothing. */
export function createEmailVerificationRequestProducer(redis: Redis | undefined): EmailVerificationRequestProducer {
  let queue: Queue<EmailVerificationJob> | undefined;
  return {
    async enqueue({ customerAccountId, salesChannelId, language }) {
      if (redis === undefined) return false;
      queue ??= new Queue<EmailVerificationJob>(EMAIL_VERIFICATION_REQUEST_QUEUE, {
        connection: redis,
        defaultJobOptions: JOB_OPTIONS,
      });
      await queue.add('request', { customerAccountId, salesChannelId, language });
      return true;
    },
    async close() {
      await queue?.close();
      queue = undefined;
    },
  };
}

/** The part of a BullMQ job the processor reads and writes. */
export interface EmailVerificationJobLike {
  readonly data: EmailVerificationJob;
  readonly progress: unknown;
  updateProgress(progress: object): Promise<void>;
}

/**
 * What the consumer runs for one job, inside the system scope: there is no
 * request behind it. A switched-off module fails the job for good; every other
 * failure is left to the retries.
 */
export function emailVerificationProcessor(
  delivery: Pick<EmailVerificationDelivery, 'deliver'>,
): (job: EmailVerificationJobLike) => Promise<void> {
  return (job) =>
    enterSystemScope(SCOPE_REASON, async () => {
      try {
        await delivery.deliver(job.data, {
          alreadySent: (job.progress as { sent?: unknown } | null | undefined)?.sent === true,
          recordSent: () => job.updateProgress({ sent: true }),
        });
      } catch (err) {
        if (err instanceof ModuleDisabledError) throw new UnrecoverableError(err.message);
        throw err;
      }
    });
}

/**
 * Build and attach the consumer where the host says this process runs one and
 * offers a connection. `attach` is `ctx.worker`, which stops it with the module.
 */
export function startEmailVerificationRequests(input: {
  readonly process: (job: EmailVerificationJobLike) => Promise<void>;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker<EmailVerificationJob>) => void;
}): void {
  if (!input.processRunsWorkers || input.moduleQueueRedis === undefined) return;
  input.attach(
    new Worker<EmailVerificationJob>(
      EMAIL_VERIFICATION_REQUEST_QUEUE,
      // The scope is entered at the site BullMQ invokes.
      (job) => enterSystemScope(SCOPE_REASON, () => input.process(job)),
      { connection: input.moduleQueueRedis, concurrency: 4 },
    ),
  );
}
