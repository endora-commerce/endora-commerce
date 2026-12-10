import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PasswordResetDelivery } from '../services/password-reset-delivery.js';
import {
  PASSWORD_RESET_REQUEST_QUEUE,
  createPasswordResetRequestProducer,
  startPasswordResetRequests,
} from './password-reset-request-worker.js';

/**
 * Issue #1422 — a job of this queue carries an e-mail address, so what BullMQ
 * keeps of it and what the worker's log lines say about it are bounded:
 *
 * - a finished job leaves Redis by age as well as by count, whether it
 *   completed or failed (`webhooks/webhook-queue.ts` is the model);
 * - the consumer's processor stores no result next to the address;
 * - the worker is attached with `logJobData: false`, so the platform's
 *   `queue job active` / `queue job failed` lines do not carry the address.
 *
 * BullMQ is replaced by a recorder: these are the options the module hands it.
 */

const bull = vi.hoisted(() => ({
  queues: [] as Array<{ name: string; options: { defaultJobOptions?: Record<string, unknown> }; added: unknown[] }>,
  workers: [] as Array<{ name: string; processor: (job: unknown) => Promise<unknown> }>,
}));
vi.mock('bullmq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('bullmq')>()),
  Queue: class {
    readonly added: unknown[] = [];
    constructor(
      readonly name: string,
      readonly options: { defaultJobOptions?: Record<string, unknown> },
    ) {
      bull.queues.push(this);
    }
    async add(name: string, data: unknown) {
      this.added.push({ name, data });
    }
    async close() {}
  },
  Worker: class {
    constructor(
      readonly name: string,
      readonly processor: (job: unknown) => Promise<unknown>,
    ) {
      bull.workers.push(this);
    }
  },
}));

const HOUR_SECONDS = 60 * 60;
const DAY_SECONDS = 24 * HOUR_SECONDS;

beforeEach(() => {
  bull.queues.length = 0;
  bull.workers.length = 0;
});

describe('the password-reset request queue — what stays of a job', () => {
  it('bounds completed and failed jobs by age as well as by count', async () => {
    const producer = createPasswordResetRequestProducer({} as never);
    await producer.enqueue({ normalizedEmail: 'buyer@example.test', salesChannelId: null, language: null, origin: 'https://shop.example.test' });

    const queue = bull.queues.find((candidate) => candidate.name === PASSWORD_RESET_REQUEST_QUEUE);
    const defaults = queue?.options.defaultJobOptions;
    expect(defaults?.['removeOnComplete']).toEqual({ age: HOUR_SECONDS, count: 100 });
    expect(defaults?.['removeOnFail']).toEqual({ age: DAY_SECONDS, count: 500 });
    await producer.close();
  });

  it('the consumer stores no result for a job', async () => {
    const delivery: Pick<PasswordResetDelivery, 'deliver' | 'recordThrottled'> = {
      deliver: vi.fn(async () => ({ status: 'sent' as const })),
      recordThrottled: vi.fn(async () => ({ status: 'recorded' as const })),
    };
    startPasswordResetRequests({ delivery, processRunsWorkers: true, moduleQueueRedis: {} as never, attach: () => undefined });
    const processor = bull.workers[0]!.processor;
    const base = { progress: undefined, updateProgress: async () => undefined };

    await expect(
      processor({ ...base, name: 'request', data: { normalizedEmail: 'buyer@example.test', salesChannelId: null, language: null, origin: 'https://shop.example.test' } }),
    ).resolves.toBeUndefined();
    await expect(
      processor({ ...base, name: 'throttled', data: { normalizedEmail: 'buyer@example.test', retryAfterSeconds: 900 } }),
    ).resolves.toBeUndefined();
    expect(delivery.deliver).toHaveBeenCalledTimes(1);
    expect(delivery.recordThrottled).toHaveBeenCalledTimes(1);
  });

  it('attaches the consumer with the job data kept out of its log lines', () => {
    const attach = vi.fn();
    const delivery = { deliver: vi.fn(), recordThrottled: vi.fn() };

    startPasswordResetRequests({ delivery, processRunsWorkers: true, moduleQueueRedis: {} as never, attach });

    expect(attach).toHaveBeenCalledTimes(1);
    expect(attach.mock.calls[0]![1]).toEqual({ logJobData: false });
  });
});
