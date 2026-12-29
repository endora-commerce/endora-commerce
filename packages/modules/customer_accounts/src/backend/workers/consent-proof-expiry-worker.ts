import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { enterSystemScope, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import type { ConsentProofService } from '../services/consent-proof-service.js';

/**
 * The clock of the proof archive (`specs/215-product-reviews/contracts/consent-proofs.md` §6): once a day the
 * proofs whose time has passed are deleted. It is this module's own, because `customers`, which runs the
 * anonymisation, can be switched off and the deletion must go on.
 *
 * BullMQ only ticks: what is due is read from the table, so a lost tick loses no deletion.
 */
export const CONSENT_PROOF_EXPIRY_QUEUE = 'customer_accounts.consent-proof-expiry';
export const CONSENT_PROOF_EXPIRY_SCHEDULER_ID = 'customer_accounts.consent-proof-expiry';
/** Once a day. */
export const CONSENT_PROOF_EXPIRY_EVERY_MS = 24 * 60 * 60 * 1000;

const SCOPE_REASON = 'customer_accounts: delete consent proofs past their retention';

export interface ConsentProofExpiryDeps {
  readonly proofs: () => Pick<ConsentProofService, 'hasDue' | 'deleteDue'>;
  readonly log: PlatformLogger;
}

/**
 * One tick. The question is asked outside any scope, so a day with nothing due writes no
 * `tenant.escape_hatch` entry; one that cannot be answered counts as yes. A failed run fails its job, and the
 * next tick retries what is still due.
 */
export async function runConsentProofExpiryTick(deps: ConsentProofExpiryDeps, now: Date = new Date()): Promise<void> {
  let due = true;
  try {
    due = await deps.proofs().hasDue(now);
  } catch (error) {
    rethrowIfModuleDisabled(error);
  }
  if (!due) return;
  try {
    const deleted = await enterSystemScope(SCOPE_REASON, () => deps.proofs().deleteDue(now));
    if (deleted > 0) deps.log.info({ deleted }, 'customer_accounts: consent proofs past their retention deleted');
  } catch (error) {
    rethrowIfModuleDisabled(error);
    deps.log.warn(
      { error: error instanceof Error ? error.message : String(error) },
      'customer_accounts: deleting consent proofs failed; the next tick retries',
    );
    throw error;
  }
}

/** Installs the schedule and its consumer where this process consumes queues; answers whether it did. */
export async function startConsentProofExpiry(
  input: ConsentProofExpiryDeps & {
    readonly processRunsWorkers: boolean;
    readonly moduleQueueRedis: Redis | undefined;
    readonly attach: (worker: Worker) => void;
    readonly onClose: (close: () => Promise<void>) => void;
  },
): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis: connection } = input;
  if (!processRunsWorkers || connection === undefined) return false;
  const queue = new Queue(CONSENT_PROOF_EXPIRY_QUEUE, {
    connection,
    defaultJobOptions: { removeOnComplete: { count: 20 }, removeOnFail: { count: 100 } },
  });
  input.onClose(() => queue.close());
  input.attach(new Worker(CONSENT_PROOF_EXPIRY_QUEUE, () => runConsentProofExpiryTick(input), { connection, concurrency: 1 }));
  await queue.upsertJobScheduler(
    CONSENT_PROOF_EXPIRY_SCHEDULER_ID,
    { every: CONSENT_PROOF_EXPIRY_EVERY_MS },
    { name: 'expire', data: {} },
  );
  return true;
}
