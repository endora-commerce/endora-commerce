import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { CustomerAccount, NewsletterSubscriber, TransactionalEmail, type Organization } from '../../helpers/package-entities.js';
import {
  captureMemberRemovedJobs,
  processMemberRemovedJob,
  type CapturedMemberRemovedJob,
} from '../../helpers/member-removed-jobs.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3115 — a person removed from a company is told by e-mail, whoever removed them: that their
 * access to this company ended, that the account was closed where it was, and that a newsletter
 * subscription they have goes on, with a link that ends it. The e-mail names nobody and gives no
 * reason; the removal never waits for it.
 */

const CODE = 'organization_member_removed';
const ADMIN = { b2b_admin_session: 'stub-admin-session' };
const STOREFRONT = { b2b_session: 'stub-customer-session' };
const UNSUBSCRIBE = /\/api\/v1\/newsletter\/unsubscribe\?token=([A-Za-z0-9_.%-]+)/;

interface SentMessage {
  to: string;
  subject?: string;
  text?: string;
  html?: string;
}

describe('organizations — the e-mail to a removed member (issue #3115)', () => {
  let h: BackendServerHandle;
  let organization: Organization;
  const jobs: CapturedMemberRemovedJob[] = [];
  const down: { value: boolean | 'silent' } = { value: false };
  const sent: SentMessage[] = [];
  const stamp = Date.now().toString().slice(-7);
  let seq = 0;

  const setActive = (active: boolean) =>
    h.em().fork().nativeUpdate(TransactionalEmail, { code: CODE }, { active });

  async function member(
    organizationId: string,
    kind: 'administrator' | 'member',
    fields: { verified?: boolean; language?: string } = {},
  ): Promise<CustomerAccount> {
    const em = h.em().fork();
    const account = em.create(CustomerAccount, {
      organizationId,
      email: `removed-${stamp}-${seq++}@example.test`,
      passwordHash: 'x',
      firstName: 'Ola',
      lastName: 'Testowa',
      organizationRoleId: await predefinedRoleIdOf(em, organizationId, kind),
      emailVerifiedAt: fields.verified === false ? null : new Date(),
      preferredLanguage: fields.language ?? null,
    });
    await em.persist(account).flush();
    return account;
  }

  async function subscribed(account: CustomerAccount): Promise<string> {
    const em = h.em().fork();
    const row = em.create(NewsletterSubscriber, {
      email: account.email,
      status: 'active',
      source: 'footer',
      customerAccountId: account.id,
      organizationId: account.organizationId,
    });
    await em.persist(row).flush();
    return row.id;
  }

  const remove = (organizationId: string, account: CustomerAccount) =>
    h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/organizations/${organizationId}/members/${account.id}`,
      cookies: ADMIN,
    });

  /** Remove the member and run the queued job. */
  async function told(account: CustomerAccount): Promise<SentMessage | undefined> {
    expect((await remove(organization.id, account)).statusCode).toBe(204);
    await processMemberRemovedJob(h, jobs.at(-1)!);
    return sent.at(-1);
  }

  beforeAll(async () => {
    h = await setupBackendServer({
      organizationsMailer: {
        send: async (message: SentMessage) => {
          sent.push(message);
          return { status: 'sent' as const };
        },
      } as never,
      moduleOverrides: captureMemberRemovedJobs(jobs, down),
    });
    organization = await seedAdHocOrganization(h.em().fork(), `Removal ${stamp}`);
    await member(organization.id, 'administrator');
    // The company shops in one channel, which speaks both languages.
    const em = h.em().fork();
    const channel = em.create(SalesChannel, {
      code: `removal_${stamp}`,
      name: { 'en-US': 'Removal shop', 'pl-PL': 'Sklep' },
      defaultLanguage: 'en-US',
      languages: ['en-US', 'pl-PL'],
      defaultCurrency: 'PLN',
      currencies: ['PLN'],
    });
    await em.persist(channel).flush();
    await h.salesChannels.cache.invalidateAll();
    await h.salesChannels.membershipService.replaceChannelsForEntity('organization', organization.id, [channel.id]);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    jobs.length = 0;
    sent.length = 0;
    down.value = false;
    await setActive(true);
  });

  it('is queued by an operator’s removal and by the company administrator’s, and by no refused one', async () => {
    const account = await member(organization.id, 'member');
    expect((await remove(organization.id, account)).statusCode).toBe(204);
    expect(jobs).toEqual([{ customerAccountId: account.id, organizationId: organization.id }]);
    expect((await remove(organization.id, account)).statusCode).toBe(404);

    const own = await member(TEST_ORGANIZATION_ID, 'member');
    const byAdministrator = (id: string) =>
      h.app.inject({ method: 'DELETE', url: `/api/v1/organizations/mine/members/${id}`, cookies: STOREFRONT });
    expect((await byAdministrator(own.id)).statusCode).toBe(204);
    expect((await byAdministrator(TEST_CUSTOMER_ID)).statusCode).toBe(409);
    expect(jobs.slice(1)).toEqual([{ customerAccountId: own.id, organizationId: TEST_ORGANIZATION_ID }]);
  });

  it.each([true, 'silent' as const])('neither fails nor holds up the removal when the queue cannot be reached (%s)', async (state) => {
    down.value = state;
    const account = await member(organization.id, 'member');
    expect((await remove(organization.id, account)).statusCode).toBe(204);
    expect((await h.em().fork().findOneOrFail(CustomerAccount, { id: account.id })).deletedAt).not.toBeNull();
  });

  it('says that the access and the account ended, and nothing of a newsletter the account does not have', async () => {
    const account = await member(organization.id, 'member');
    const message = await told(account);
    expect(message?.to).toBe(account.email);
    expect(message?.subject).toBe(`Your access to ${organization.name} has ended`);
    expect(message?.text).toContain(`no longer have access to the company account of ${organization.name}`);
    expect(message?.text).toContain('Your customer account was closed');
    expect(message?.text).not.toMatch(/newsletter/i);
  });

  it('writes in the language of the account', async () => {
    const message = await told(await member(organization.id, 'member', { language: 'pl-PL' }));
    expect(message?.subject).toBe(`Twój dostęp do ${organization.name} został zakończony`);
  });

  it('says of an account that is open in another company only that this access ended', async () => {
    const other = await seedAdHocOrganization(h.em().fork(), `Removal other ${stamp}`);
    const account = await member(other.id, 'member');
    await processMemberRemovedJob(h, { customerAccountId: account.id, organizationId: organization.id });
    expect(sent.at(-1)?.text).toContain('no longer have access');
    expect(sent.at(-1)?.text).not.toContain('was closed');
  });

  it('adds that the newsletter goes on, with a link that ends it without signing in', async () => {
    const account = await member(organization.id, 'member');
    const subscriberId = await subscribed(account);
    const statusOf = async () =>
      (await h.em().fork().findOneOrFail(NewsletterSubscriber, { id: subscriberId })).status;

    const message = await told(account);
    expect(message?.text).toContain(`Your newsletter subscription for ${account.email} goes on`);
    expect(await statusOf()).toBe('active');

    // What the page behind the link sends when the person confirms, signed in or not.
    const token = decodeURIComponent(UNSUBSCRIBE.exec(message?.text ?? '')?.[1] ?? '');
    const ended = await h.app.inject({ method: 'POST', url: '/api/v1/newsletter/unsubscribe', payload: { token } });
    expect(ended.json()).toEqual({ data: { ok: true } });
    expect(await statusOf()).toBe('unsubscribed');
  });

  it('says nothing of the newsletter while the newsletter is off', async () => {
    const account = await member(organization.id, 'member');
    await subscribed(account);
    await withModuleOff('newsletter', 'deactivated', async () => {
      const message = await told(account);
      expect(message?.to).toBe(account.email);
      expect(message?.text).not.toMatch(/newsletter/i);
    });
  });

  it('is not sent to an address nobody verified, to a member who is back, or while the template is off', async () => {
    await told(await member(organization.id, 'member', { verified: false }));

    const back = await member(organization.id, 'member');
    await processMemberRemovedJob(h, { customerAccountId: back.id, organizationId: organization.id });

    await setActive(false);
    await told(await member(organization.id, 'member'));
    expect(sent).toEqual([]);
  });
});
