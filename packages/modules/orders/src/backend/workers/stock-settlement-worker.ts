import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import type { OrderStockSettlementApplyService } from '../services/order-stock-settlement-apply-service.js';
import type { OrderStockSettlementPreviewService } from '../services/order-stock-settlement-preview-service.js';

/**
 * Issue #3898 — the consumer that builds a preview or applies a stock settlement started from the
 * screen (Principle X, modelled on `transition-effect-sweep-worker.ts`). One job per start: a preview,
 * or an apply naming the settlement;
 * concurrency 1, so two settlements' batches never run at once in a process, and the settlement's row
 * lock keeps a CLI run and this one from taking the same batch.
 *
 * A job is never retried by BullMQ: a failed batch rolled back whole, and the operator carries on by
 * starting it again, which resumes. A refusal or a pause — the switch or `inventory` off — completes
 * the job and is logged; the settlement stays where it stopped.
 *
 * The screen's routes add the jobs through {@link StockSettlementQueueProducer}; the consumer is built
 * only where the host says this process consumes queues and offers a connection.
 */
export const STOCK_SETTLEMENT_QUEUE = 'orders.stock_settlement';

/** A preview to build, or a settlement to apply. A job without `kind` is an apply (part 2's shape). */
export type StockSettlementJobData =
  | { readonly kind: 'preview' }
  | { readonly kind?: 'apply'; readonly settlementId: string };

export interface StockSettlementWorkerDeps {
  readonly settlements: Pick<OrderStockSettlementApplyService, 'apply'>;
  readonly previews: Pick<OrderStockSettlementPreviewService, 'preview'>;
  readonly log: PlatformLogger;
}

export const STOCK_SETTLEMENT_SCOPE_REASON = 'orders: apply a stock settlement of sent orders';

/** One job: the preview built, or the settlement applied or carried on, inside a system scope. */
export async function runStockSettlementJob(deps: StockSettlementWorkerDeps, data: StockSettlementJobData): Promise<void> {
  try {
    await enterSystemScope(STOCK_SETTLEMENT_SCOPE_REASON, async () => {
      const result = data.kind === 'preview' ? await deps.previews.preview() : await deps.settlements.apply(data.settlementId);
      if ('refused' in result) {
        deps.log.info(
          {
            kind: data.kind ?? 'apply',
            ...('settlementId' in result && result.settlementId ? { settlementId: result.settlementId } : {}),
            refused: result.refused,
            ...('paused' in result && result.paused ? { paused: true } : {}),
          },
          'orders: a stock settlement did not run to its end; starting it again carries on',
        );
      }
    });
  } catch (error) {
    rethrowIfModuleDisabled(error);
    throw error;
  }
}

/** Adds the job. */
export async function enqueueStockSettlement(queue: Pick<Queue<StockSettlementJobData>, 'add'>, job: StockSettlementJobData): Promise<void> {
  await queue.add(job.kind === 'preview' ? 'preview' : 'apply', job, { attempts: 1 });
}

/**
 * The screen's producer: the queue opened once, on the first job, over the module's connection. With
 * no connection there is no queue and {@link enqueue} answers `false` — the route says so instead of
 * leaving a start that nothing would run.
 */
export class StockSettlementQueueProducer {
  #queue: Queue<StockSettlementJobData> | null = null;

  constructor(private readonly redis: Redis | undefined) {}

  /** Whether a job added now would be run by something. */
  available(): boolean {
    return this.redis !== undefined;
  }

  async enqueue(job: StockSettlementJobData): Promise<boolean> {
    if (this.redis === undefined) return false;
    this.#queue ??= new Queue<StockSettlementJobData>(STOCK_SETTLEMENT_QUEUE, { connection: this.redis });
    await enqueueStockSettlement(this.#queue, job);
    return true;
  }

  async close(): Promise<void> {
    await this.#queue?.close();
    this.#queue = null;
  }
}

export function buildStockSettlementWorker(deps: StockSettlementWorkerDeps & { readonly redis: Redis }): Worker<StockSettlementJobData> {
  return new Worker<StockSettlementJobData>(STOCK_SETTLEMENT_QUEUE, (job) => runStockSettlementJob(deps, job.data), {
    connection: deps.redis,
    concurrency: 1,
  });
}

/** Builds the consumer where this process runs workers and has a connection; answers whether it did. */
export function startStockSettlementWorker(
  input: StockSettlementWorkerDeps & {
    readonly processRunsWorkers: boolean;
    readonly moduleQueueRedis: Redis | undefined;
    readonly attach: (worker: Worker<StockSettlementJobData>) => void;
  },
): boolean {
  const { processRunsWorkers, moduleQueueRedis } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  input.attach(buildStockSettlementWorker({ redis: moduleQueueRedis, settlements: input.settlements, previews: input.previews, log: input.log }));
  return true;
}
