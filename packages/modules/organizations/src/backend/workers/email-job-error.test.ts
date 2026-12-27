import { inspect } from 'node:util';
import { UnrecoverableError } from 'bullmq';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { describe, expect, it } from 'vitest';
import { emailVerificationProcessor } from './email-verification-request-worker.js';
import { memberRemovedProcessor } from './member-removed-worker.js';

const refused = (responseCode: number) =>
  Object.assign(new Error(`${responseCode} <someone@example.test> refused`), { code: 'EENVELOPE', responseCode });

const JOBS = {
  'the e-mail to a removed member': (error: Error) =>
    memberRemovedProcessor({ deliver: async () => Promise.reject(error) })({ data: { customerAccountId: 'a', organizationId: 'o' } }),
  'the verification e-mail': (error: Error) =>
    emailVerificationProcessor({ deliver: async () => Promise.reject(error) })({
      data: { customerAccountId: 'a', salesChannelId: null, language: null },
      progress: 0,
      updateProgress: async () => undefined,
    }),
};

describe.each(Object.entries(JOBS))('%s — what its job fails with', (_name, run) => {
  const failure = (error: Error) => run(error).then(() => null, (err: unknown) => err as Error);

  it('names the code and the status, never the address, and tries a refusal for good only once', async () => {
    const forGood = await failure(refused(550));
    expect(forGood).toBeInstanceOf(UnrecoverableError);
    expect(forGood?.message).toBe('the e-mail was not sent: Error, code EENVELOPE, SMTP status 550');
    const forNow = await failure(refused(451));
    expect(forNow).not.toBeInstanceOf(UnrecoverableError);
    expect(inspect([forGood, forNow])).not.toContain('someone@example.test');
  });

  it('fails for good with the module switched off', async () => {
    expect(await failure(new ModuleDisabledError('organizations'))).toBeInstanceOf(UnrecoverableError);
  });
});
