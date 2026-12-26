import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE_NAME } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';

import { CustomerAccount } from '../../helpers/package-entities.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import {
  captureEmailVerificationJobs,
  processEmailVerificationJob,
  type CapturedEmailVerificationJob,
} from '../../helpers/email-verification-jobs.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3174 — a private customer verifies their e-mail address.
 *
 * Registration queues the message, on the channel and in the language of the
 * registration, and never waits for it; the consumer mints the token and sends
 * the link. *Send again* does the same, answers alike in every case and is
 * limited; an address an administrator changed is asked to be proven too. A
 * link proves the address it was sent to and no other. An unverified customer
 * can do what they could before, and an account that existed before is written
 * to only when its owner asks.
 */

const ORIGIN = 'https://verify-shop.example.test';
const ALLOW = 'customers.allow_registration_without_organization';
const POLICY = 'organizations.registration.conflict_policy';
const LINK = /\/verify\?token=([A-Za-z0-9_%-]+)/;

interface SentMessage {
  to: string;
  subject?: string;
  text?: string;
  kind?: string;
  messageId?: string;
  meta?: object;
}

describe('organizations — a customer proves their e-mail address (issue #3174)', () => {
  let h: BackendServerHandle;
  let channel: SalesChannel;
  const jobs: CapturedEmailVerificationJob[] = [];
  const down = { value: false };
  const sent: SentMessage[] = [];
  const stamp = Date.now().toString().slice(-7);
  let seq = 0;

  const setForAll = (code: string, value: unknown) =>
    h.settings.adminService.setValueForAllChannels(code, value, null, { actorAdminUserId: null });

  beforeAll(async () => {
    h = await setupBackendServer({
      organizationsMailer: {
        send: async (message: SentMessage) => {
          sent.push(message);
          return { status: 'sent' as const };
        },
      } as never,
      moduleOverrides: captureEmailVerificationJobs(jobs, down),
    });
    const em = h.em().fork();
    channel = em.create(SalesChannel, {
      code: `verify_mail_${stamp}`,
      name: { 'en-US': 'Verify shop', 'pl-PL': 'Sklep' },
      defaultLanguage: 'pl-PL',
      languages: ['pl-PL', 'en-US'],
      defaultCurrency: 'PLN',
      currencies: ['PLN'],
    });
    await em.persist(channel).flush();
    await h.salesChannels.cache.invalidateAll();
    await h.settings.adminService.setValueForSubset('sales_channels.storefront_url', [channel.code], ORIGIN, null, { actorAdminUserId: null });
    await setForAll(ALLOW, true);
  });

  afterAll(async () => {
    await setForAll(ALLOW, false);
    await setForAll(POLICY, 'refuse');
    await teardownBackendServer(h);
  });

  beforeEach(() => {
    jobs.length = 0;
    sent.length = 0;
    down.value = false;
  });

  interface Registered {
    id: string;
    email: string;
    cookie: string;
  }

  const headers = (language: string | undefined, cookie?: string) => ({
    'x-sales-channel': channel.code,
    ...(language ? { 'accept-language': language } : {}),
    ...(cookie ? { cookie: `${SESSION_COOKIE_NAME}=${cookie}` } : {}),
  });

  async function register(language: string | undefined = 'pl-PL'): Promise<Registered> {
    const email = `verify-${stamp}-${seq++}@example.test`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/customers/register',
      headers: headers(language),
      payload: { email, password: 'a-very-strong-pass', firstName: 'Ola', lastName: 'Testowa', acceptedTermsVersion: 'v1' },
    });
    expect(res.statusCode, res.body).toBe(201);
    return {
      id: (res.json() as { data: { customerAccount: { id: string } } }).data.customerAccount.id,
      email,
      cookie: res.cookies.find((cookie) => cookie.name === SESSION_COOKIE_NAME)!.value,
    };
  }

  const resend = (cookie: string | undefined, language = 'pl-PL') =>
    h.app.inject({ method: 'POST', url: '/api/v1/me/email-verification/resend', headers: headers(language, cookie) });

  const verify = (token: string) =>
    h.app.inject({ method: 'POST', url: '/api/v1/auth/email-verification/verify', payload: { token } });

  /** Runs the queued jobs and answers the token of the last message sent to `email`. */
  async function linkTokenOf(email: string): Promise<string> {
    for (const job of jobs.splice(0)) await processEmailVerificationJob(h, job);
    const message = sent.filter((candidate) => candidate.to === email).at(-1);
    expect(message, `a message to ${email}`).toBeDefined();
    return decodeURIComponent(LINK.exec(message!.text!)![1]!);
  }

  const account = (id: string) => h.em().fork().findOneOrFail(CustomerAccount, { id });

  const patchEmail = async (target: Registered, email: string) => {
    const { organizationId, updatedAt } = await account(target.id);
    return h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/organizations/${organizationId}/members/${target.id}`,
      cookies: { b2b_session: 'stub-admin-session' },
      payload: { email, expectedUpdatedAt: updatedAt.toISOString() },
    });
  };

  it.each([
    ['pl-PL', 'pl-PL', 'Potwierdź swój adres e-mail', '/pl/verify?token='],
    ['en-US', 'en-US', 'Verify your email address', '/en/verify?token='],
    ['fr-FR', 'pl-PL', 'Potwierdź swój adres e-mail', '/pl/verify?token='],
  ])('registration in %s: one message, on its channel and in %s', async (asked, language, subject, path) => {
    const customer = await register(asked);

    expect(jobs).toEqual([{ customerAccountId: customer.id, salesChannelId: channel.id, language }]);
    expect(sent, 'the registration itself sends nothing').toEqual([]);

    expect(await processEmailVerificationJob(h, jobs[0]!)).toEqual([{ sent: true }]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: customer.email, kind: 'customer_email_verification' });
    expect(sent[0]!.subject).toContain(subject);
    expect(sent[0]!.text).toContain(`${ORIGIN}${path}`);
  });

  it('the link verifies the address, once and for good', async () => {
    const customer = await register();
    expect((await account(customer.id)).emailVerifiedAt ?? null).toBeNull();

    const token = await linkTokenOf(customer.email);
    expect((await verify(token)).statusCode).toBe(200);

    expect((await account(customer.id)).emailVerifiedAt).toBeInstanceOf(Date);
    expect((await verify(token)).statusCode).toBe(200);
  });

  it('a registration stands when the message cannot be queued', async () => {
    down.value = true;
    const customer = await register();
    expect((await account(customer.id)).emailVerifiedAt ?? null).toBeNull();
    const me = await h.app.inject({ method: 'GET', url: '/api/v1/me', headers: headers('pl-PL', customer.cookie) });
    expect(me.statusCode).toBe(200);
  });

  it('a job taken again after its message went out sends nothing', async () => {
    await register();
    await processEmailVerificationJob(h, jobs[0]!, { sent: true });
    expect(sent).toEqual([]);
  });

  it('a message that went out is not sent again because its progress could not be recorded', async () => {
    const customer = await register();
    const processor = h.container.resolve<(job: unknown) => Promise<void>>('organizationsEmailVerificationProcessor');
    await processor({
      data: jobs[0]!,
      progress: undefined,
      updateProgress: async () => {
        throw new Error('queue unreachable');
      },
    });
    expect(sent.map((message) => message.to)).toEqual([customer.email]);
  });

  it('the delivery log keeps no link', async () => {
    const customer = await register();
    const token = await linkTokenOf(customer.email);
    const { meta, messageId } = sent.at(-1)!;
    expect(meta).toMatchObject({ customerAccountId: customer.id });
    expect(JSON.stringify({ meta, messageId })).not.toContain(token);
  });

  it.each([
    ['verified meanwhile', { emailVerifiedAt: new Date() }],
    ['blocked', { blockedAt: new Date() }],
    ['deleted', { deletedAt: new Date() }],
  ])('an account %s is written nothing', async (_what, change) => {
    const customer = await register();
    await h.em().fork().nativeUpdate(CustomerAccount, { id: customer.id }, change);
    await processEmailVerificationJob(h, jobs[0]!);
    expect(sent).toEqual([]);
  });

  describe('Send again', () => {
    it('sends another message, in the language of the page; the link before it works no longer', async () => {
      const customer = await register();
      const first = await linkTokenOf(customer.email);

      const res = await resend(customer.cookie, 'en-US');
      expect(res.statusCode).toBe(202);
      expect(res.body).toBe('');
      expect(jobs).toEqual([{ customerAccountId: customer.id, salesChannelId: channel.id, language: 'en-US' }]);

      const second = await linkTokenOf(customer.email);
      expect(sent.at(-1)!.subject).toContain('Verify your email address');
      expect(await verify(first)).toMatchObject({ statusCode: 400 });
      expect((await account(customer.id)).emailVerifiedAt ?? null).toBeNull();
      expect((await verify(second)).statusCode).toBe(200);
    });

    it('answers the same over the limit, for a verified account and without a queue, and sends nothing', async () => {
      const limited = await register();
      jobs.length = 0;
      for (let i = 0; i < 6; i += 1) expect((await resend(limited.cookie)).statusCode).toBe(202);
      expect(jobs, 'five an hour').toHaveLength(5);

      const verified = await register();
      await h.em().fork().nativeUpdate(CustomerAccount, { id: verified.id }, { emailVerifiedAt: new Date() });
      const unqueued = await register();
      jobs.length = 0;
      const answers = [await resend(limited.cookie), await resend(verified.cookie)];
      down.value = true;
      answers.push(await resend(unqueued.cookie));
      expect(answers.map((res) => [res.statusCode, res.body])).toEqual([[202, ''], [202, ''], [202, '']]);
      expect(jobs).toEqual([]);
    });

    it('needs a session', async () => {
      expect((await resend(undefined)).statusCode).toBe(401);
    });

    it('tells a registrant who waits to join a company about their request, as the first message did', async () => {
      await setForAll(POLICY, 'join_request');
      const taxId = (await seedAdHocOrganization(h.em().fork(), `Verify Taken ${stamp}`)).taxId!;
      const email = `verify-join-${stamp}@example.test`;
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/organizations/register',
        headers: headers('pl-PL'),
        payload: {
          organization: {
            name: `Verify Typed ${stamp}`,
            taxId,
            registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
          },
          firstUser: { email, password: 'a-very-strong-password-mail!', firstName: 'Ola', lastName: 'Testowa' },
          acceptedTermsVersion: '1.0.0',
        },
      });
      expect(res.statusCode, res.body).toBe(202);
      const first = sent.find((message) => message.to === email)!;
      const { id } = await h.em().fork().findOneOrFail(CustomerAccount, { email });

      sent.length = 0;
      await processEmailVerificationJob(h, { customerAccountId: id, salesChannelId: channel.id, language: 'pl-PL' });

      expect(sent).toHaveLength(1);
      expect(sent[0]!.kind).toBe(first.kind);
      expect(sent[0]!.subject).toBe(first.subject);
    });
  });

  describe('an address an administrator changed', () => {
    it('is asked to be proven: one message to the new address, in the language the account prefers', async () => {
      const customer = await register('en-US');
      await linkTokenOf(customer.email);
      const email = `verify-changed-${stamp}-${seq++}@example.test`;

      expect((await patchEmail(customer, email)).statusCode).toBe(200);

      expect(jobs).toEqual([{ customerAccountId: customer.id, salesChannelId: null, language: null }]);
      sent.length = 0;
      const token = await linkTokenOf(email);
      expect(sent.map((message) => message.to)).toEqual([email]);
      expect(sent[0]!.subject).toContain('Verify your email address');
      expect(sent[0]!.text).toContain(`${ORIGIN}/en/verify?token=`);
      expect((await verify(token)).statusCode).toBe(200);
      expect((await account(customer.id)).emailVerifiedAt).toBeInstanceOf(Date);
    });

    it.each([
      ['the channel the customer belongs to, not the first of several', true],
      ['the default channel when it belongs to several and registered on none', false],
    ])('links to %s', async (_what, recorded) => {
      const customer = await register();
      const { organizationId } = await account(customer.id);
      const em = h.em().fork();
      const other = em.create(SalesChannel, {
        code: `verify_other_${stamp}_${seq++}`,
        name: { 'en-US': 'Other', 'pl-PL': 'Inny' },
        defaultLanguage: 'pl-PL',
        languages: ['pl-PL', 'en-US'],
        defaultCurrency: 'PLN',
        currencies: ['PLN'],
      });
      await em.persist(other).flush();
      await h.salesChannels.cache.invalidateAll();
      await em.getConnection().execute(
        `insert into sales_channel_organizations (sales_channel_id, organization_id) values (?, ?)`,
        [other.id, organizationId],
      );
      await em.getConnection().execute(`update organizations set registered_sales_channel_id = ? where id = ?`, [
        recorded ? channel.id : null,
        organizationId,
      ]);
      const email = `verify-channel-${stamp}-${seq++}@example.test`;
      expect((await patchEmail(customer, email)).statusCode).toBe(200);
      await linkTokenOf(email);
      expect(sent.at(-1)!.text!.includes(ORIGIN)).toBe(recorded);
    });

    it('is not proven by the link sent to the address before it', async () => {
      const customer = await register();
      const old = await linkTokenOf(customer.email);
      expect((await patchEmail(customer, `verify-moved-${stamp}-${seq++}@example.test`)).statusCode).toBe(200);

      const res = await verify(old);

      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'TOKEN_INVALID_OR_EXPIRED' } });
      expect((await account(customer.id)).emailVerifiedAt ?? null).toBeNull();
    });

    it('asks for nothing when the address stays as it is', async () => {
      const customer = await register();
      jobs.length = 0;
      expect((await patchEmail(customer, customer.email)).statusCode).toBe(200);
      expect(jobs).toEqual([]);
    });
  });
});
