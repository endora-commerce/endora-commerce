import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';

import { EmailDelivery, Organization } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { resetEmailContents } from '../../helpers/shared-rows.js';
import { uniqueNip } from '../../helpers/polish-tax-id.js';

/**
 * Issue #3107 — the approval and the rejection e-mail of a company are written
 * in the language the buyer registered in, when the channel offers it (issue #3346), with the template of the channel the
 * company registered on. They used the system-default channel for both. The
 * harness' system-default channel is en-US, so the Polish cases tell the
 * language, and the subject the second channel overrides tells the channel.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };

describe('organizations — the approval and rejection e-mails follow the registration', () => {
  let h: BackendServerHandle;
  let channel: SalesChannel;
  let defaultChannelId: string;
  const stamp = Date.now().toString().slice(-7);
  let seq = 0;

  beforeAll(async () => {
    h = await setupBackendServer();
    await h.settings.adminService.setValueForAllChannels('organizations.moderation.mode', 'manual', null, { actorAdminUserId: null });
    const em = h.em().fork();
    channel = em.create(SalesChannel, {
      code: `mod_mail_${stamp}`,
      name: { 'en-US': 'Second shop', 'pl-PL': 'Drugi sklep' },
      defaultLanguage: 'pl-PL',
      languages: ['pl-PL', 'en-US'],
      defaultCurrency: 'PLN',
      currencies: ['PLN'],
    });
    await em.persist(channel).flush();
    await h.salesChannels.cache.invalidateAll();
    defaultChannelId = (await em.findOneOrFail(SalesChannel, { systemDefault: true })).id;
    // The second channel's own wording of the approval, in both languages.
    for (const [language, subject] of [
      ['pl-PL', 'Drugi sklep: firma zatwierdzona'],
      ['en-US', 'Second shop: company approved'],
    ]) {
      await em.getConnection().execute(
        `insert into "transactional_email_contents" ("id","email_id","sales_channel_id","language","subject","content","version","created_at","updated_at")
         select gen_random_uuid(), "id", ?, ?, ?, coalesce("default_content" -> 'languages' -> ?, '{}'::jsonb), 1, now(), now()
           from "transactional_emails" where "code" = 'organization_approved'`,
        [channel.id, language, subject, language],
      );
    }
  });

  afterAll(async () => {
    await resetEmailContents(h.em()); // later files read the stored content (issue #3449)
    await teardownBackendServer(h);
  });

  async function register(acceptLanguage: string): Promise<{ id: string; version: number; email: string }> {
    const n = seq++;
    const email = `mod-mail-${stamp}-${n}@example.test`;
    const name = `Moderation Mail ${stamp} ${n}`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      headers: { 'x-sales-channel': channel.code, 'accept-language': acceptLanguage },
      payload: {
        organization: {
          name,
          taxId: `PL${uniqueNip()}`,
          registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
        },
        firstUser: { email, password: 'a-very-strong-password-mail!', firstName: 'Ola', lastName: 'Testowa' },
        acceptedTermsVersion: '1.0.0',
      },
    });
    expect(res.statusCode, res.body).toBe(202);
    const org = await h.em().fork().findOneOrFail(Organization, { name });
    expect(org.registeredSalesChannelId).toBe(channel.id);
    return { id: org.id, version: org.version, email };
  }

  async function decide(org: { id: string; version: number; email: string }, action: 'approve' | 'reject'): Promise<string | undefined> {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${org.id}/${action}`,
      cookies: ADMIN,
      payload: { expectedVersion: org.version, ...(action === 'reject' ? { reason: 'No tax ID.', notifyCustomerEmail: true } : {}) },
    });
    expect(res.statusCode, res.body).toBe(200);
    const sent = await h.em().fork().find(EmailDelivery, { recipient: org.email, kind: `organization_${action === 'approve' ? 'approved' : 'rejected'}` });
    expect(sent).toHaveLength(1);
    return sent[0]!.subject ?? undefined;
  }

  const connectTo = (organizationId: string, channelIds: [string, ...string[]]) =>
    h.salesChannels.membershipService.replaceChannelsForEntity('organization', organizationId, channelIds);

  it.each([
    ['pl-PL', 'Drugi sklep: firma zatwierdzona', 'Rejestracja Organizacji odrzucona'],
    ['en-US', 'Second shop: company approved', 'Organization registration rejected'],
  ])('registered in %s: "%s" and "%s"', async (language, approved, rejected) => {
    expect(await decide(await register(language), 'approve')).toBe(approved);
    expect(await decide(await register(language), 'reject')).toBe(rejected);
  });

  it('keeps the channel of the registration when the company is on several', async () => {
    const org = await register('pl-PL');
    await connectTo(org.id, [defaultChannelId, channel.id]);
    expect(await decide(org, 'approve')).toBe('Drugi sklep: firma zatwierdzona');
  });

  // Issue #3346 — the harness' default channel offers en-US only, so the buyer's Polish gives way to it.
  it('uses the default channel, in a language it offers, once the company is not on that one', async () => {
    const org = await register('pl-PL');
    await connectTo(org.id, [defaultChannelId]);
    expect(await decide(org, 'approve')).toBe('Your organization has been verified');
  });

  it('uses the only channel left once the channel of the registration was deleted', async () => {
    const org = await register('pl-PL');
    await h
      .em()
      .getConnection()
      .execute('update organizations set registered_sales_channel_id = ? where id = ?', ['00000000-0000-4000-8000-000000310709', org.id]);
    expect(await decide(org, 'approve')).toBe('Drugi sklep: firma zatwierdzona');
  });
});
