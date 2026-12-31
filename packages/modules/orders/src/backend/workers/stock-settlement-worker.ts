import { Worker, type Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import type { OrderStockSettlementApplyService } from '../services/order-stock-settlement-apply-service.js';

/**
 * Issue #3898 — the consumer that applies a stock settlement started from the screen (Principle X,
 * modelled on `transition-effect-sweep-worker.ts`). One job per start, naming the settlement;
 * concurrency 1, so two settlements' batches never run at once in a process, and the settlement's row
 * lock keeps a CLI run and this one from taking the same batch.
 *
 * A job is never retried by BullMQ: a failed batch rolled back whole, and the operator carries on by
 * starting it again, which resumes. A refusal or a pause — the switch or `inventory` off — completes
 * the job and is logged; the settlement stays where it stopped.
 *
 * The queue a job is added to is the producer's (the screen's route); this builds the consumer only,
 * where the host says this process consumes queues and offers a connection.
 */
export const STOCK_SETTLEMENT_QUEUE = 'orders.stock_settlement';

export interface StockSettlementJobData {
  readonly settlementId: string;
}

export interface StockSettlementWorkerDeps {
  readonly settlements: Pick<OrderStockSettlementApplyService, 'apply'>;
  readonly log: PlatformLogger;
}

export const STOCK_SETTLEMENT_SCOPE_REASON = 'orders: apply a stock settlement of sent orders';

/** One job: the settlement applied, or carried on, inside a system scope. */
export async function runStockSettlementJob(deps: StockSettlementWorkerDeps, data: StockSettlementJobData): Promise<void> {
  try {
    await enterSystemScope(STOCK_SETTLEMENT_SCOPE_REASON, async () => {
      const result = await deps.settlements.apply(data.settlementId);
      if ('refused' in result) {
        deps.log.info(
          { settlementId: data.settlementId, refused: result.refused, ...('paused' in result && result.paused ? { paused: true } : {}) },
          'orders: a stock settlement did not run to its end; starting it again carries on',
        );
      }
    });
  } catch (error) {
    rethrowIfModuleDisabled(error);
    throw error;
  }
}

/** Adds the job that applies `settlementId`. */
export async function enqueueStockSettlement(queue: Pick<Queue<StockSettlementJobData>, 'add'>, settlementId: string): Promise<void> {
  await queue.add('apply', { settlementId }, { attempts: 1 });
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
  input.attach(buildStockSettlementWorker({ redis: moduleQueueRedis, settlements: input.settlements, log: input.log }));
  return true;
}
