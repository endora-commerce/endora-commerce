import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import type { InvoiceEmailAttempt, InvoiceEmailDispatcher } from '../services/invoice-email-dispatch.js';

/**
 * The e-mails about a document that was just issued, sent from a queue (issue
 * #3513, Constitution X), shaped as `returns`' notifications are: a mail server
 * that does not answer is tried again, and a restart loses nothing queued. A
 * process that stops between storing the document and queuing sends nothing; a
 * vendor that reports the number again is then what asks once more.
 *
 * **A job carries the document's id and nothing else.** Whether it is mailed, to
 * whom and what it says is read when the job runs. What an attempt sent is kept
 * on the job's progress — account ids, never an address — so the next one
 * repeats none of it. One the mail server took just before the process stopped is
 * not on it, and is sent a second time.
 */
export const INVOICE_EMAIL_QUEUE = 'invoices.issued.email';
export const INVOICE_EMAIL_SCOPE_REASON = 'invoices: send the e-mail about an issued document';

export interface InvoiceEmailJob {
  readonly invoiceId: string;
}

export interface InvoiceEmailProducer {
  /** Answers whether a job was enqueued: `false` without a queue. */
  enqueue(invoiceId: string): Promise<boolean>;
  close(): Promise<void>;
}

/** The producing side; the queue is built on first use, so a process that never produces opens nothing. */
export function createInvoiceEmailProducer(redis: Redis | undefined): InvoiceEmailProducer {
  let queue: Queue<InvoiceEmailJob> | undefined;
  const open = (connection: Redis): Queue<InvoiceEmailJob> =>
    (queue ??= new Queue<InvoiceEmailJob>(INVOICE_EMAIL_QUEUE, {
      connection,
      defaultJobOptions: {
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 500 },
        attempts: 5,
        backoff: { type: 'exponential', delay: 10_000 },
      },
    }));
  return {
    async enqueue(invoiceId) {
      if (redis === undefined) return false;
      // One job per document: a redelivered event adds nothing.
      await open(redis).add('issued', { invoiceId }, { jobId: `issued-${invoiceId}` });
      return true;
    },
    async close() {
      await queue?.close();
      queue = undefined;
    },
  };
}

/** The part of a BullMQ job the processor reads and writes. */
export interface InvoiceEmailJobLike {
  readonly data: InvoiceEmailJob;
  readonly progress: unknown;
  updateProgress(progress: object): Promise<void>;
}

function doneOf(progress: unknown): string[] {
  const done = (progress as { done?: unknown } | null | undefined)?.done;
  return Array.isArray(done) ? done.filter((key): key is string => typeof key === 'string') : [];
}

type Dispatcher = Pick<InvoiceEmailDispatcher, 'sendIssued'>;

/** What the worker runs for one job, inside the system scope: there is no request behind it. */
export function runInvoiceEmailJob(dispatcher: Dispatcher, job: InvoiceEmailJobLike): Promise<void> {
  const attempt: InvoiceEmailAttempt = {
    done: doneOf(job.progress),
    record: (done) => job.updateProgress({ done: [...done] }),
  };
  return enterSystemScope(INVOICE_EMAIL_SCOPE_REASON, () => dispatcher.sendIssued(job.data.invoiceId, attempt));
}

/** Builds and attaches the consumer where this process runs one and there is a connection. Answers whether it did. */
export function startInvoiceEmails(input: {
  readonly dispatcher: Dispatcher;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker<InvoiceEmailJob>) => void;
}): boolean {
  if (!input.processRunsWorkers || input.moduleQueueRedis === undefined) return false;
  input.attach(
    new Worker<InvoiceEmailJob>(INVOICE_EMAIL_QUEUE, (job) => runInvoiceEmailJob(input.dispatcher, job), {
      connection: input.moduleQueueRedis,
      concurrency: 4,
    }),
  );
  return true;
}
