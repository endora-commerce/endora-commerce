import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
  type CapturedPasswordResetJob,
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
  const sent: SentMessage[] = [];
  /** Addresses whose next send fails once, to drive a retry. */
  const failOnce = new Set<string>();

  beforeAll(async () => {
    h = await setupBackendServer({
      organizationsMailer: {
        send: async (message: SentMessage) => {
          if (failOnce.delete(message.to)) throw new Error('transport down');
          sent.push(message);
          return { status: 'sent' as const };
        },
      } as never,
      moduleOverrides: capturePasswordResetJobs(jobs),
    });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  beforeEach(() => {
    jobs.length = 0;
    sent.length = 0;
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

    expect(run.outcome).toEqual({ status: 'sent' });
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

    expect(run.outcome).toEqual({ status: 'no_account' });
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
    expect(retry.outcome).toEqual({ status: 'sent' });
    // A run of the job after it sent — a stalled job taken again — does nothing.
    const again = await processPasswordResetJob(h, job, retry.progress.at(-1));
    expect(again.outcome).toEqual({ status: 'already_sent' });

    expect(await liveTokensOf(known.id), 'only the token that was mailed may work').toBe(1);
    expect(sent.filter((m) => m.to === known.email)).toHaveLength(1);
  });

  it('keeps the throttle: the sixth request for one address is refused and queues nothing', async () => {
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
});
