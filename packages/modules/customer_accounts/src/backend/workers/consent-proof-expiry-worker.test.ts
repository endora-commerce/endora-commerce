import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONSENT_PROOF_EXPIRY_EVERY_MS,
  CONSENT_PROOF_EXPIRY_QUEUE,
  CONSENT_PROOF_EXPIRY_SCHEDULER_ID,
  runConsentProofExpiryTick,
  startConsentProofExpiry,
} from './consent-proof-expiry-worker.js';

const bull = vi.hoisted(() => ({
  schedules: [] as unknown[][],
  workers: [] as Array<{ name: string; run: () => Promise<unknown> }>,
}));
vi.mock('bullmq', () => ({
  Queue: class {
    constructor(readonly name: string) {}
    readonly upsertJobScheduler = async (...args: unknown[]) => void bull.schedules.push([this.name, ...args]);
    readonly close = async () => undefined;
  },
  Worker: class {
    constructor(
      readonly name: string,
      readonly run: () => Promise<unknown>,
    ) {
      bull.workers.push(this);
    }
  },
}));

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
const proofsWith = (hasDue: () => Promise<boolean>, deleteDue: () => Promise<number>) => {
  const proofs = { hasDue: vi.fn(hasDue), deleteDue: vi.fn(deleteDue) };
  return { proofs, deps: { proofs: () => proofs, log } };
};

beforeEach(() => {
  bull.schedules.length = 0;
  bull.workers.length = 0;
});

describe('the daily deletion of expired consent proofs', () => {
  it('deletes nothing on a day with nothing due', async () => {
    const { proofs, deps } = proofsWith(async () => false, async () => 0);
    await runConsentProofExpiryTick(deps);
    expect(proofs.deleteDue).not.toHaveBeenCalled();
  });

  it('deletes what is due at the moment of the tick, also when the question could not be answered', async () => {
    const now = new Date('2033-01-01T12:00:00Z');
    for (const answer of [async () => true, async () => Promise.reject(new Error('no answer'))]) {
      const { proofs, deps } = proofsWith(answer, async () => 2);
      await runConsentProofExpiryTick(deps, now);
      expect(proofs.deleteDue).toHaveBeenCalledExactlyOnceWith(now);
    }
  });

  it('fails its job when a proof could not be deleted', async () => {
    const { deps } = proofsWith(async () => true, async () => Promise.reject(new Error('one failed')));
    await expect(runConsentProofExpiryTick(deps)).rejects.toThrow('one failed');
  });

  it('is scheduled daily, and only where this process consumes queues', async () => {
    const { proofs, deps } = proofsWith(async () => true, async () => 0);
    const attach = vi.fn();
    const start = (processRunsWorkers: boolean, moduleQueueRedis: unknown) =>
      startConsentProofExpiry({
        ...deps,
        processRunsWorkers,
        moduleQueueRedis: moduleQueueRedis as never,
        attach,
        onClose: () => undefined,
      });
    expect(await start(false, {})).toBe(false);
    expect(await start(true, undefined)).toBe(false);
    expect(attach).not.toHaveBeenCalled();
    expect(await start(true, {})).toBe(true);
    expect(attach).toHaveBeenCalledExactlyOnceWith(bull.workers[0]);
    expect(bull.schedules).toEqual([
      [CONSENT_PROOF_EXPIRY_QUEUE, CONSENT_PROOF_EXPIRY_SCHEDULER_ID, { every: CONSENT_PROOF_EXPIRY_EVERY_MS }, { name: 'expire', data: {} }],
    ]);
    await bull.workers[0]!.run();
    expect(proofs.deleteDue).toHaveBeenCalledOnce();
  });
});
