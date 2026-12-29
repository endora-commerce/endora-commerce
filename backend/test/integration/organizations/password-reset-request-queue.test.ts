import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';

import { CustomerAccount, Organization, PasswordResetToken } from '../../helpers/package-entities.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import {
  capturePasswordResetJobs,
  processPasswordResetJob,
  processThrottledResetJob,
  type CapturedPasswordResetJob,
  type CapturedThrottledResetJob,
} from '../../helpers/password-reset-jobs.js';

/**
 * Issue #1422 — the self-service password-reset request costs the same for every
 * address.
 *
 * After the throttle, `POST /api/v1/auth/password-reset/request` queues
 * `{ normalizedEmail, salesChannelId, language, origin }` for every address and
 * answers an empty 202. It reads no account and writes no token: the consumer
 * looks the address up, mints the token and sends the link, so neither the
 * token nor the link is ever in the queue.
 *
 * The shared test server has no queue connection, so the route's producer is
 * swapped for one that records the jobs and the processor is driven directly.
 * `password-reset-request-worker.test.ts` beside this file runs the module's
 * own consumer on a real Redis.
 *
 * Owner ruling of 2026-12-09 — the `customer_account.authentication_throttled`
 * audit entry stays, written by the consumer: a refused request queues a
 * `throttled` job for every address, at most one per address per delay, and
 * the consumer writes the entry only when an account has the address.
 */

interface SentMessage {
  to: string;
  subject?: string;
  text?: string;
  kind?: string;
}

const RESET_THRESHOLD = 5;
const NEW_PASSWORD = 'Replaced-pass-1422!';
const LINK = /\/password-reset\/confirm\?token=([A-Za-z0-9_%-]+)/;

describe('organizations — the password-reset request is queued for every address (issue #1422)', () => {
  let h: BackendServerHandle;
  const jobs: CapturedPasswordResetJob[] = [];
  const throttled: CapturedThrottledResetJob[] = [];
  const sent: SentMessage[] = [];
  /** Addresses whose next send fails once, to drive a retry. */
  const failOnce = new Set<string>();
  /** Addresses whose next `throttled` enqueue fails once. */
  const failThrottledOnce = new Set<string>();

  beforeAll(async () => {
    h = await setupBackendServer({
      organizationsMailer: {
        send: async (message: SentMessage) => {
          if (failOnce.delete(message.to)) throw new Error('transport down');
          sent.push(message);
          return { status: 'sent' as const };
        },
      } as never,
      moduleOverrides: capturePasswordResetJobs(jobs, throttled, failThrottledOnce),
    });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  beforeEach(() => {
    jobs.length = 0;
    throttled.length = 0;
    sent.length = 0;
    failThrottledOnce.clear();
  });

  let sequence = 0;
  const seedCustomer = async (prefix = 'reset-1422-'): Promise<{ id: string; email: string }> => {
    sequence += 1;
    const em = h.em();
    const stamp = `${Date.now()}${sequence}${Math.floor(Math.random() * 1000)}`;
    const organization = em.create(Organization, {
      name: `Reset 1422 ${stamp} Co`,
      taxId: `PL1422${stamp.slice(-6)}`,
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Testowa 2', city: 'Warszawa', postalCode: '00-142', country: 'PL' },
    });
    await em.persist(organization).flush();
    const email = `${prefix}${stamp}@example.test`;
    const account = em.create(CustomerAccount, {
      organizationId: organization.id,
      email,
      passwordHash: 'x'.repeat(60),
      firstName: 'Reset',
      lastName: 'Customer',
      organizationRoleId: await predefinedRoleIdOf(em, organization.id, 'administrator'),
      emailVerifiedAt: new Date(),
    });
    await em.persist(account).flush();
    return { id: account.id, email };
  };

  const requestReset = (email: string) =>
    h.app.inject({ method: 'POST', url: '/api/v1/auth/password-reset/request', payload: { email } });

  const tokensOf = (customerAccountId: string) =>
    h.em().fork().count(PasswordResetToken, { customerAccountId });
  const liveTokensOf = (customerAccountId: string) =>
    h.em().fork().count(PasswordResetToken, { customerAccountId, consumedAt: null });

  it('does the same work for a known and an unknown address: one job each, no token written', async () => {
    const known = await seedCustomer();
    const unknown = `nobody-1422-${Date.now()}@example.test`;

    const knownReply = await requestReset(known.email.toUpperCase());
    const unknownReply = await requestReset(unknown);

    for (const res of [knownReply, unknownReply]) {
      expect(res.statusCode).toBe(202);
      expect(res.body).toBe('');
    }
    expect(await tokensOf(known.id), 'the request must not mint a token').toBe(0);
    expect(jobs).toHaveLength(2);
    expect(jobs.map((job) => Object.keys(job).sort())).toEqual([
      ['language', 'normalizedEmail', 'origin', 'salesChannelId'],
      ['language', 'normalizedEmail', 'origin', 'salesChannelId'],
    ]);
    expect(jobs[0]!.normalizedEmail).toBe(known.email);
    expect(jobs[1]!.normalizedEmail).toBe(unknown);
    // Apart from the address, the two jobs are the same job.
    const { normalizedEmail: _k, ...knownRest } = jobs[0]!;
    const { normalizedEmail: _u, ...unknownRest } = jobs[1]!;
    expect(knownRest).toEqual(unknownRest);
    expect(knownRest.origin).toBe('http://localhost:3000');
    expect(sent, 'nothing is sent by the request itself').toEqual([]);
  });

  it('mints one token and sends one e-mail when the job for a known address runs', async () => {
    const known = await seedCustomer();
    await requestReset(known.email);

    const run = await processPasswordResetJob(h, jobs[0]!);

    expect(run.outcome, 'the job stores no result').toBeUndefined();
    expect(await tokensOf(known.id)).toBe(1);
    const mine = sent.filter((m) => m.to === known.email);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.kind).toBe('customer_password_reset');
    const link = LINK.exec(mine[0]!.text ?? '');
    expect(link, `the text part must carry the link: ${mine[0]!.text}`).not.toBeNull();

    const confirm = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/confirm',
      payload: { token: decodeURIComponent(link![1]!), newPassword: NEW_PASSWORD },
    });
    expect(confirm.statusCode, confirm.body).toBe(200);
  });

  it('mints nothing and sends nothing when the job for an unknown address runs', async () => {
    const unknown = `nobody-1422-${Date.now()}@example.test`;
    await requestReset(unknown);
    const allTokens = () => h.em().fork().count(PasswordResetToken, {});
    const before = await allTokens();

    const run = await processPasswordResetJob(h, jobs[0]!);

    expect(run.outcome, 'the job stores no result').toBeUndefined();
    expect(sent).toEqual([]);
    expect(await allTokens()).toBe(before);
  });

  it('a retried job leaves one usable token and sends one e-mail', async () => {
    const known = await seedCustomer();
    await requestReset(known.email);
    const job = jobs[0]!;

    failOnce.add(known.email);
    await expect(processPasswordResetJob(h, job)).rejects.toThrow();
    const retry = await processPasswordResetJob(h, job);
    expect(retry.progress).toEqual([{ sent: true }]);
    // A run of the job after it sent — a stalled job taken again — does nothing.
    const again = await processPasswordResetJob(h, job, retry.progress.at(-1));
    expect(again.progress, 'a run after the send records nothing').toEqual([]);

    expect(await liveTokensOf(known.id), 'only the token that was mailed may work').toBe(1);
    expect(sent.filter((m) => m.to === known.email)).toHaveLength(1);
  });

  it('keeps the throttle: the sixth request for one address is refused and queues no further request', async () => {
    const known = await seedCustomer();
    for (let i = 0; i < RESET_THRESHOLD; i += 1) {
      expect((await requestReset(known.email)).statusCode).toBe(202);
    }
    const refused = await requestReset(known.email);

    expect(refused.statusCode).toBe(429);
    expect((refused.json() as { error: { code: string } }).error.code).toBe('CUSTOMER_AUTHENTICATION_THROTTLED');
    expect(jobs).toHaveLength(RESET_THRESHOLD);
    expect(await tokensOf(known.id)).toBe(0);
  });

  describe('a refused request (owner ruling of 2026-12-09)', () => {
    const THROTTLED_ACTION = 'customer_account.authentication_throttled';
    const unknownAddress = () => `nobody-1422-throttled-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
    const entriesFor = (objectId: string) => h.em().fork().count(AuditLogEntry, { action: THROTTLED_ACTION, objectId });
    const allEntries = () => h.em().fork().count(AuditLogEntry, { action: THROTTLED_ACTION });

    /** Fill the reset budget of `email`, then send `refused` more requests; answers the refused replies. */
    const exhaust = async (email: string, refused = 1) => {
      for (let i = 0; i < RESET_THRESHOLD; i += 1) {
        expect((await requestReset(email)).statusCode).toBe(202);
      }
      const replies = [];
      for (let i = 0; i < refused; i += 1) replies.push(await requestReset(email));
      return replies;
    };

    /**
     * The `throttled` jobs of these addresses only. The route does not wait for
     * the queue, so the job of a request an earlier test had refused can arrive
     * after `beforeEach` has emptied the list.
     */
    const throttledFor = (...emails: string[]) => throttled.filter((job) => emails.includes(job.normalizedEmail));
    const waitForThrottled = async (count: number, ...emails: string[]): Promise<CapturedThrottledResetJob[]> => {
      await vi.waitFor(() => expect(throttledFor(...emails)).toHaveLength(count), { timeout: 5_000, interval: 20 });
      return throttledFor(...emails);
    };

    /** Every queue call a refused request started has had its turn. */
    const settle = async (): Promise<void> => {
      await h.container.resolve<Redis>('redis').ping();
      await new Promise((resolve) => setImmediate(resolve));
    };

    it('queues a throttled job for a known address, and the consumer writes the audit entry', async () => {
      const known = await seedCustomer();
      const [refused] = await exhaust(known.email);

      expect(refused!.statusCode).toBe(429);
      const [job] = await waitForThrottled(1, known.email);
      expect(job).toEqual({ normalizedEmail: known.email, retryAfterSeconds: expect.any(Number) });
      expect(await entriesFor(known.id), 'the request path writes no audit entry').toBe(0);

      const outcome = await processThrottledResetJob(h, job!);

      expect(outcome, 'the job stores no result').toBeUndefined();
      const entries = await h.em().fork().find(AuditLogEntry, { action: THROTTLED_ACTION, objectId: known.id });
      expect(entries).toHaveLength(1);
      expect(entries[0]!.objectType).toBe('customer_account');
      expect(entries[0]!.stateAfter).toMatchObject({
        factor: 'password_reset',
        retryAfterSeconds: job!.retryAfterSeconds,
      });
    });

    it('writes no audit entry when the throttled job is for an address no account has', async () => {
      const unknown = unknownAddress();
      await exhaust(unknown);
      const [job] = await waitForThrottled(1, unknown);
      const before = await allEntries();

      const outcome = await processThrottledResetJob(h, job!);

      expect(outcome, 'the job stores no result').toBeUndefined();
      expect(await allEntries()).toBe(before);
    });

    it('answers and queues the same for a known and an unknown address', async () => {
      const known = await seedCustomer();
      const unknown = unknownAddress();
      const entriesBefore = await allEntries();

      const [knownReply] = await exhaust(known.email);
      const [unknownReply] = await exhaust(unknown);
      await waitForThrottled(2, known.email, unknown);
      await settle();

      for (const reply of [knownReply!, unknownReply!]) {
        expect(reply.statusCode).toBe(429);
        expect(reply.headers['retry-after']).toEqual(expect.any(String));
      }
      const bodyOf = (reply: typeof knownReply) => {
        const body = reply!.json() as { error: { code: string; message: string; details: { retryAfterSeconds: number } } };
        return { code: body.error.code, message: body.error.message, detailKeys: Object.keys(body.error.details).sort() };
      };
      expect(bodyOf(knownReply)).toEqual(bodyOf(unknownReply));
      expect(bodyOf(knownReply).code).toBe('CUSTOMER_AUTHENTICATION_THROTTLED');

      // The same work on the request path: the same jobs, and nothing written.
      expect(jobs.filter((job) => job.normalizedEmail === known.email)).toHaveLength(RESET_THRESHOLD);
      expect(jobs.filter((job) => job.normalizedEmail === unknown)).toHaveLength(RESET_THRESHOLD);
      const queued = throttledFor(known.email, unknown);
      expect(queued.map((job) => job.normalizedEmail)).toEqual([known.email, unknown]);
      expect(queued.map((job) => Object.keys(job).sort())).toEqual([
        ['normalizedEmail', 'retryAfterSeconds'],
        ['normalizedEmail', 'retryAfterSeconds'],
      ]);
      expect(await tokensOf(known.id)).toBe(0);
      expect(await allEntries(), 'the request path writes no audit entry').toBe(entriesBefore);
    });

    it('queues one throttled job however often the address is refused during one delay', async () => {
      const known = await seedCustomer();
      const unknown = unknownAddress();

      const knownReplies = await exhaust(known.email, 4);
      const unknownReplies = await exhaust(unknown, 4);
      await waitForThrottled(2, known.email, unknown);
      await settle();

      expect([...knownReplies, ...unknownReplies].map((reply) => reply.statusCode)).toEqual(Array(8).fill(429));
      expect(throttledFor(known.email)).toHaveLength(1);
      expect(throttledFor(unknown)).toHaveLength(1);
    });

    it('gives the claim back when the throttled job could not be queued, so the next refusal queues it', async () => {
      const known = await seedCustomer();
      failThrottledOnce.add(known.email);

      const [first] = await exhaust(known.email);
      expect(first!.statusCode).toBe(429);
      await vi.waitFor(() => expect(failThrottledOnce.has(known.email)).toBe(false), { timeout: 5_000, interval: 20 });
      await settle();
      expect(throttledFor(known.email), 'the failed enqueue queued nothing').toEqual([]);

      const second = await requestReset(known.email);

      expect(second.statusCode).toBe(429);
      await waitForThrottled(1, known.email);
    });
  });
});
