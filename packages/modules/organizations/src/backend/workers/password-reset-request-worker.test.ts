import { describe, expect, it, vi } from 'vitest';
import type { ChannelUrlFacts, EmailMailerPort } from '@endora-commerce/contracts';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { PasswordResetDelivery, type PasswordResetRequestJob } from '../services/password-reset-delivery.js';
import type { OrgTemplateEmail } from '../services/org-template-email.js';
import {
  PASSWORD_RESET_REQUEST_QUEUE,
  createPasswordResetRequestProducer,
  passwordResetRequestProcessor,
  startPasswordResetRequests,
  type PasswordResetRequestJobLike,
} from './password-reset-request-worker.js';

/**
 * Issue #1422 — the self-service password-reset request is answered with a 202
 * for every address after it is queued; this consumer looks the address up,
 * mints the token and sends the link. The token and the link exist only inside
 * the job's run, never in the job.
 */
const CHANNEL_ID = '6b1d3a52-0c2e-4f57-9a3b-0123456789ab';
const PL_CHANNEL: ChannelUrlFacts = { languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: false };

const KNOWN: PasswordResetRequestJob = {
  normalizedEmail: 'buyer@example.test',
  salesChannelId: CHANNEL_ID,
  language: 'en-US',
  origin: 'https://shop.example.test',
};

function job(data: PasswordResetRequestJob, progress: unknown = undefined): PasswordResetRequestJobLike & { saved: object[] } {
  const saved: object[] = [];
  return { name: 'request', data, progress, saved, updateProgress: async (p: object) => void saved.push(p) };
}

interface Harness {
  delivery: PasswordResetDelivery;
  minted: string[];
  sent: Array<{ to: string; resetUrl: string; salesChannelId?: string; language?: string; messageId: string }>;
  /** What `recordResetRequestThrottled` was asked to record. */
  throttled: Array<{ email: string; retryAfterSeconds: number }>;
}

function harness(over: { known?: string[]; failSends?: number; templateHandles?: boolean } = {}): Harness {
  const known = new Set(over.known ?? ['buyer@example.test']);
  const minted: string[] = [];
  const sent: Harness['sent'] = [];
  const throttled: Harness['throttled'] = [];
  let failures = over.failSends ?? 0;
  const templateEmail: OrgTemplateEmail = {
    trySend: vi.fn(async (input: { to: string; messageId: string; variables: Record<string, string>; salesChannelId?: string; language?: string }) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error('transport down');
      }
      sent.push({
        to: input.to,
        messageId: input.messageId,
        resetUrl: input.variables['resetUrl']!,
        ...(input.salesChannelId ? { salesChannelId: input.salesChannelId } : {}),
        ...(input.language ? { language: input.language } : {}),
      });
      return true;
    }),
  } as unknown as OrgTemplateEmail;
  const mailer = { send: vi.fn(async () => ({ status: 'sent' as const })) } as unknown as EmailMailerPort;
  const delivery = new PasswordResetDelivery({
    tokens: () => ({
      issueResetToken: async (email: string) => {
        if (!known.has(email)) return { rawToken: null };
        const rawToken = `token-${minted.length + 1}`;
        minted.push(rawToken);
        return { rawToken };
      },
      recordResetRequestThrottled: async (email: string, details: { retryAfterSeconds: number }) => {
        if (!known.has(email)) return { recorded: false };
        throttled.push({ email, retryAfterSeconds: details.retryAfterSeconds });
        return { recorded: true };
      },
    }),
    channelById: async (id) => (id === CHANNEL_ID ? PL_CHANNEL : null),
    email: { templateEmail, mailer },
    log: { warn: () => undefined },
  });
  return { delivery, minted, sent, throttled };
}

describe('passwordResetRequestProcessor', () => {
  it('mints one token and sends one e-mail with the link for a known address', async () => {
    const h = harness();
    const j = job(KNOWN);

    await expect(passwordResetRequestProcessor(h.delivery)(j), 'the job stores no result').resolves.toBeUndefined();

    expect(h.minted).toEqual(['token-1']);
    expect(h.sent).toEqual([
      {
        to: 'buyer@example.test',
        messageId: expect.stringMatching(/^customer-pwd-reset\.[0-9a-f]{16}$/) as unknown as string,
        resetUrl: 'https://shop.example.test/en/password-reset/confirm?token=token-1',
        salesChannelId: CHANNEL_ID,
        language: 'en-US',
      },
    ]);
    expect(j.saved).toEqual([{ sent: true }]);
  });

  it('mints nothing and sends nothing for an address no account has', async () => {
    const h = harness();
    const j = job({ ...KNOWN, normalizedEmail: 'nobody@example.test' });

    await expect(passwordResetRequestProcessor(h.delivery)(j), 'the job stores no result').resolves.toBeUndefined();

    expect(h.minted).toEqual([]);
    expect(h.sent).toEqual([]);
    expect(j.saved).toEqual([]);
  });

  it('neither mints nor sends again when an earlier attempt of the job already sent', async () => {
    const h = harness();

    await expect(passwordResetRequestProcessor(h.delivery)(job(KNOWN, { sent: true }))).resolves.toBeUndefined();

    expect(h.minted).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it('fails the attempt when the send fails, and the retry sends the e-mail once', async () => {
    const h = harness({ failSends: 1 });
    const first = job(KNOWN);

    await expect(passwordResetRequestProcessor(h.delivery)(first)).rejects.toThrow('transport down');
    expect(first.saved, 'a failed send is not recorded as sent').toEqual([]);

    const retry = job(KNOWN, first.progress);
    await expect(passwordResetRequestProcessor(h.delivery)(retry)).resolves.toBeUndefined();

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.resetUrl).toContain('token=token-2');
  });

  it('composes the link without a language prefix when the request named no channel', async () => {
    const h = harness();

    await passwordResetRequestProcessor(h.delivery)(job({ ...KNOWN, salesChannelId: null, language: null }));

    expect(h.sent[0]!.resetUrl).toBe('https://shop.example.test/password-reset/confirm?token=token-1');
  });

  it('runs the job in the system scope with a reason', async () => {
    const scopes: Array<{ mode?: string; reason?: string } | undefined> = [];
    const delivery = { deliver: vi.fn(async () => {
      scopes.push(getTenantContext() as { mode?: string; reason?: string } | undefined);
      return { status: 'no_account' as const };
    }), recordThrottled: vi.fn(async () => ({ status: 'no_account' as const })) };

    await passwordResetRequestProcessor(delivery)(job(KNOWN));

    expect(scopes[0]?.mode).toBe('system');
    expect(scopes[0]?.reason?.trim()).toBeTruthy();
  });
});

describe('a job that meets a switched-off module', () => {
  const offDelivery = () => ({
    deliver: vi.fn(async () => {
      throw new ModuleDisabledError('customer_accounts');
    }),
    recordThrottled: vi.fn(async () => {
      throw new ModuleDisabledError('customer_accounts');
    }),
  });

  it('fails a request job for good, so the queue does not retry it', async () => {
    const run = passwordResetRequestProcessor(offDelivery())(job(KNOWN));

    await expect(run).rejects.toMatchObject({ name: 'UnrecoverableError' });
    await expect(run).rejects.toThrow('customer_accounts');
  });

  it('fails a throttled job for good, so the queue does not retry it', async () => {
    const run = passwordResetRequestProcessor(offDelivery())({
      name: 'throttled',
      data: { normalizedEmail: 'buyer@example.test', retryAfterSeconds: 900 },
      progress: undefined,
      updateProgress: async () => undefined,
    });

    await expect(run).rejects.toMatchObject({ name: 'UnrecoverableError' });
  });

  it('leaves any other failure to the retries', async () => {
    const h = harness({ failSends: 1 });

    const run = passwordResetRequestProcessor(h.delivery)(job(KNOWN));

    await expect(run).rejects.toThrow('transport down');
    await expect(run).rejects.not.toMatchObject({ name: 'UnrecoverableError' });
  });
});

describe('the producer and the consumer', () => {
  it('names the queue after the module', () => {
    expect(PASSWORD_RESET_REQUEST_QUEUE).toBe('organizations.password_reset.request');
  });

  it('enqueues nothing without a queue connection (the shared test server)', async () => {
    const producer = createPasswordResetRequestProducer(undefined);
    expect(await producer.enqueue(KNOWN)).toBe(false);
    await producer.close();
  });

  it('starts no consumer where the host runs no workers or offers no connection', () => {
    const attach = vi.fn();
    const { delivery } = harness();
    expect(startPasswordResetRequests({ delivery, processRunsWorkers: false, moduleQueueRedis: {} as never, attach })).toBe(false);
    expect(startPasswordResetRequests({ delivery, processRunsWorkers: true, moduleQueueRedis: undefined, attach })).toBe(false);
    expect(attach).not.toHaveBeenCalled();
  });
});

describe('a throttled job (owner ruling of 2026-12-09)', () => {
  const throttledJob = (normalizedEmail: string): PasswordResetRequestJobLike => ({
    name: 'throttled',
    data: { normalizedEmail, retryAfterSeconds: 900 },
    progress: undefined,
    updateProgress: async () => undefined,
  });

  it('records the refusal for the account that has the address, and mints and sends nothing', async () => {
    const h = harness();

    await expect(passwordResetRequestProcessor(h.delivery)(throttledJob('buyer@example.test'))).resolves.toBeUndefined();

    expect(h.throttled).toEqual([{ email: 'buyer@example.test', retryAfterSeconds: 900 }]);
    expect(h.minted).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it('records nothing for an address no account has', async () => {
    const h = harness();

    await expect(passwordResetRequestProcessor(h.delivery)(throttledJob('nobody@example.test'))).resolves.toBeUndefined();

    expect(h.throttled).toEqual([]);
  });

  it('enqueues nothing without a queue connection', async () => {
    const producer = createPasswordResetRequestProducer(undefined);
    expect(await producer.enqueueThrottled({ normalizedEmail: 'buyer@example.test', retryAfterSeconds: 900 })).toBe(false);
    await producer.close();
  });
});
