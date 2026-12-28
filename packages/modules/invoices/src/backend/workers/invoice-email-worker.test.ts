import { describe, expect, it, vi } from 'vitest';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import type { InvoiceEmailAttempt } from '../services/invoice-email-dispatch.js';
import { createInvoiceEmailProducer, runInvoiceEmailJob, startInvoiceEmails } from './invoice-email-worker.js';

describe('the queue of the e-mails about an issued document (#3513)', () => {
  it('runs a job inside a scope, with what an earlier attempt sent, and keeps what this one does', async () => {
    let scoped = false;
    const updateProgress = vi.fn(async () => undefined);
    const sendIssued = vi.fn(async (_id: string, attempt?: InvoiceEmailAttempt) => {
      scoped = getTenantContext() !== undefined;
      expect(attempt!.done).toEqual(['payer:p1']);
      await attempt!.record(['payer:p1', 'buyer']);
    });
    await runInvoiceEmailJob({ sendIssued }, { data: { invoiceId: 'inv' }, progress: { done: ['payer:p1', 7] }, updateProgress });
    expect(scoped).toBe(true);
    expect(sendIssued).toHaveBeenCalledExactlyOnceWith('inv', expect.anything());
    expect(updateProgress).toHaveBeenCalledWith({ done: ['payer:p1', 'buyer'] });
  });

  it('a failure fails the job, so it is tried again', async () => {
    const sendIssued = async () => Promise.reject(new Error('the mail server is down'));
    await expect(
      runInvoiceEmailJob({ sendIssued }, { data: { invoiceId: 'inv' }, progress: 0, updateProgress: async () => undefined }),
    ).rejects.toThrow('the mail server is down');
  });

  it('takes nothing, and starts nothing, without a connection', async () => {
    await expect(createInvoiceEmailProducer(undefined).enqueue('inv')).resolves.toBe(false);
    const attach = vi.fn();
    expect(startInvoiceEmails({ dispatcher: { sendIssued: vi.fn() }, processRunsWorkers: true, moduleQueueRedis: undefined, attach })).toBe(false);
    expect(attach).not.toHaveBeenCalled();
  });
});
