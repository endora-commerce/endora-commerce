import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { URL_REDIRECTS_COMPILE_QUEUE } from '../services/compile-service.js';

/**
 * `url_redirects.compile` — the consumer of the channel compiles (`specs/213-url-redirects/` T038),
 * where the host says this process consumes queues; `attach` is `ctx.worker`, which pauses it with
 * the module. One job at a time: two compiles of one channel wait on each other anyway.
 */

const COMPILE_SCOPE_REASON = 'url_redirects: compile a channel map from platform-global rules';

export interface CompileJobData {
  readonly channelId: string;
}

export function startCompileWorker(input: {
  readonly connection: Redis;
  readonly run: (channelId: string) => Promise<unknown>;
  readonly attach: (worker: Worker<CompileJobData>) => void;
  readonly log: { error(obj: object, msg: string): void };
  /** BullMQ's key prefix; a test's own, so a shared Redis keeps runs apart. */
  readonly prefix?: string;
}): void {
  // A job runs with no caller: the scope is opened here, on the platform-global rules it reads.
  const worker = new Worker<CompileJobData>(URL_REDIRECTS_COMPILE_QUEUE, (job) => enterSystemScope(COMPILE_SCOPE_REASON, () => input.run(job.data.channelId)), {
    connection: input.connection,
    concurrency: 1,
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
  });
  worker.on('failed', (job, err) => {
    input.log.error({ err, channelId: job?.data.channelId }, 'url_redirects: a channel compile failed; the previous map keeps serving');
  });
  input.attach(worker);
}
