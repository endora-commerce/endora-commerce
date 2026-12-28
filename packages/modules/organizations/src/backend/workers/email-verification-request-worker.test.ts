import { describe, expect, it, vi } from 'vitest';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import type { EmailVerificationJob } from '../services/email-verification-delivery.js';
import {
  createEmailVerificationRequestProducer,
  emailVerificationProcessor,
  startEmailVerificationRequests,
  type EmailVerificationJobLike,
} from './email-verification-request-worker.js';

/** Issue #3174 — the verification e-mails' consumer; what it sends is `backend/test/integration/organizations/customer-email-verification.test.ts`. */

const DATA: EmailVerificationJob = { customerAccountId: 'c', salesChannelId: null, language: null };

function job(progress: unknown = undefined): EmailVerificationJobLike & { saved: object[] } {
  const saved: object[] = [];
  return { data: DATA, progress, saved, updateProgress: async (p: object) => void saved.push(p) };
}

describe('the e-mail verification consumer', () => {
  it('runs in the system scope and records that the message went out', async () => {
    const scopes: unknown[] = [];
    const processor = emailVerificationProcessor({
      deliver: async (_job, attempt) => {
        scopes.push((getTenantContext() as { mode?: string } | undefined)?.mode);
        expect(attempt.alreadySent).toBe(false);
        await attempt.recordSent();
        return 'sent';
      },
    });
    const first = job();
    await processor(first);
    expect(scopes).toEqual(['system']);
    expect(first.saved).toEqual([{ sent: true }]);
  });

  it('tells a job taken again that its message went out', async () => {
    const deliver = vi.fn(async () => 'already_sent' as const);
    await emailVerificationProcessor({ deliver })(job({ sent: true }));
    expect(deliver).toHaveBeenCalledWith(DATA, expect.objectContaining({ alreadySent: true }));
  });

  it('fails for good when a module it needs is switched off, and leaves other failures to the retries', async () => {
    const failing = (error: Error) => emailVerificationProcessor({ deliver: async () => Promise.reject(error) })(job());
    await expect(failing(new ModuleDisabledError('customer_accounts'))).rejects.toMatchObject({ name: 'UnrecoverableError' });
    await expect(failing(new Error('transport down'))).rejects.toThrow('the e-mail was not sent: Error');
  });

  it('queues nothing and attaches nothing in a composition without queues', async () => {
    expect(await createEmailVerificationRequestProducer(undefined).enqueue(DATA)).toBe(false);
    const attach = vi.fn();
    startEmailVerificationRequests({ process: async () => undefined, processRunsWorkers: true, moduleQueueRedis: undefined, attach });
    expect(attach).not.toHaveBeenCalled();
  });
});
