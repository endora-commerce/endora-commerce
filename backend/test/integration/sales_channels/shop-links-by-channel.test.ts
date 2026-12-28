import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OrganizationMailChannelPort } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { NewsletterSubscriber } from '../../../../packages/modules/newsletter/dist/backend/entities/newsletter-subscriber.entity.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3206 — three links that used to open the deployment's storefront whatever the channel: the
 * invitation to a company, the password reset an operator starts, and the pages after a newsletter
 * link. The host and the language prefix are one channel's now.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
/** What the harness registers as `storefrontBaseUrl`. */
const DEPLOYMENT = 'http://localhost:3000';

describe('links to the shop open the shop of their own channel (issue #3206)', () => {
  let h: BackendServerHandle;
  let pl: SalesChannel;
  let en: SalesChannel;
  let bare: SalesChannel;
  let defaultChannelId: string;
  const sent: Array<{ to: string; text?: string }> = [];
  const stamp = Date.now().toString().slice(-7);
  let seq = 0;

  beforeAll(async () => {
    h = await setupBackendServer({
      organizationsMailer: {
        send: async (message: { to: string; text?: string }) => {
          sent.push(message);
          return { status: 'sent' as const };
        },
      } as never,
    });
    const em = h.em().fork();
    const create = (suffix: string, defaultLanguage: string) =>
      em.create(SalesChannel, {
        code: `links_${suffix}_${stamp}`,
        name: { 'en-US': suffix, 'pl-PL': suffix },
        defaultLanguage,
        languages: ['pl-PL', 'en-US'],
        defaultCurrency: 'PLN',
        currencies: ['PLN'],
        prefixDefaultLanguage: true,
      });
    [pl, en, bare] = [create('pl', 'pl-PL'), create('en', 'en-US'), create('bare', 'pl-PL')];
    await em.persist([pl, en, bare]).flush();
    defaultChannelId = (await em.findOneOrFail(SalesChannel, { systemDefault: true })).id;
    await h.salesChannels.cache.invalidateAll();
    for (const [channel, address] of [[pl, 'https://pl.example.test/shop/'], [en, 'https://en.example.test']] as const) {
      await h.settings.adminService.setValueForSubset('sales_channels.storefront_url', [channel.code], address, null, { actorAdminUserId: null });
    }
  });
  afterAll(() => teardownBackendServer(h));

  async function customer(registered: SalesChannel | null, connected: SalesChannel[]) {
    const em = h.em();
    const n = seq++;
    const { id } = await seedAdHocOrganization(em, `Links ${stamp} ${n}`);
    await em.getConnection().execute('update "organizations" set "registered_sales_channel_id" = ? where "id" = ?', [registered?.id ?? null, id]);
    em.clear();
    if (connected.length > 0) {
      await h.salesChannels.membershipService.replaceChannelsForEntity('organization', id, connected.map((c) => c.id) as [string, ...string[]]);
    }
    const account = em.create(CustomerAccount, {
      organizationId: id,
      email: `links-${stamp}-${n}@example.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Ola',
      lastName: 'Testowa',
      organizationRoleId: await predefinedRoleIdOf(em, id, 'administrator'),
      emailVerifiedAt: new Date(),
    });
    await em.persist(account).flush();
    return { id: account.id, email: account.email, organizationId: id };
  }

  const linkTo = (address: string): string => {
    const message = sent.find(({ to }) => to === address);
    expect(message, `no e-mail to ${address}`).toBeDefined();
    const text = String(message!.text);
    return /https?:\/\/[^\s?]+(?=\?token=)/.exec(text)?.[0] ?? text;
  };

  it.each([
    ['the channel it registered on', () => [pl, [pl, en]] as const, 'https://pl.example.test/shop/pl/password-reset/confirm'],
    ['its only channel', () => [null, [en]] as const, 'https://en.example.test/en/password-reset/confirm'],
    ['the only channel left when it was disconnected from the one it registered on', () => [pl, [en]] as const, 'https://en.example.test/en/password-reset/confirm'],
    ['a channel without an address', () => [bare, [bare]] as const, `${DEPLOYMENT}/pl/password-reset/confirm`],
  ])('the password reset an operator starts opens %s', async (_case, channels, page) => {
    const [registered, connected] = channels();
    const { id, email } = await customer(registered, [...connected]);
    const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/customers/${id}/password-reset`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    expect(linkTo(email)).toBe(page);
  });

  it.each([
    ['the customer’s language while the channel offers it', 'en-US', 'en', 'password'],
    ['the channel’s default language while it does not', 'de-DE', 'pl', 'hasł'],
  ])('the password reset an operator starts is written in %s, and so is its page (issue #3346)', async (_case, language, prefix, word) => {
    const { id, email } = await customer(pl, [pl]);
    await h.em().getConnection().execute('update "customer_accounts" set "preferred_language" = ? where "id" = ?', [language, id]);
    const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/customers/${id}/password-reset`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    expect(linkTo(email)).toBe(`https://pl.example.test/shop/${prefix}/password-reset/confirm`);
    expect(sent.find(({ to }) => to === email)!.text!.replace(/https?:\S+/g, '')).toContain(word);
  });

  it('a registered channel the company has left gives way to the default one when two others are connected', async () => {
    const { organizationId } = await customer(pl, [en, bare]);
    const port = h.container.resolve<OrganizationMailChannelPort>('organizationMailChannelPort');
    expect(await port.mailChannelIdFor(organizationId)).toBe(defaultChannelId);
    expect(await port.mailChannelIdFor('00000000-0000-4000-8000-00000000dead')).toBe(defaultChannelId);
  });

  it('a registered channel that was switched off gives way to the only active one', async () => {
    const em = h.em().fork();
    const off = em.create(SalesChannel, {
      code: `links_off_${stamp}`,
      name: { 'en-US': 'off', 'pl-PL': 'off' },
      defaultLanguage: 'pl-PL',
      languages: ['pl-PL'],
      defaultCurrency: 'PLN',
      currencies: ['PLN'],
      active: false,
    });
    await em.persist(off).flush();
    await h.salesChannels.cache.invalidateAll();
    const { organizationId } = await customer(off, [off, en]);
    const port = h.container.resolve<OrganizationMailChannelPort>('organizationMailChannelPort');
    expect(await port.mailChannelIdFor(organizationId)).toBe(en.id);
  });

  const invite = async (organizationId: string, requestChannel: SalesChannel) => {
    const invited = `links-invited-${stamp}-${seq++}@example.test`;
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${organizationId}/members/invite`,
      cookies: ADMIN,
      headers: { 'x-sales-channel': requestChannel.code },
      payload: { email: invited },
    });
    expect(res.statusCode, res.body).toBe(201);
    return sent.find((message) => message.to === invited);
  };

  it.each([
    ['the channel the company registered on', () => [pl, [pl, en]] as const, 'https://pl.example.test/shop/pl/invitations/', 'pl'],
    ['its only channel', () => [null, [en]] as const, 'https://en.example.test/en/invitations/', 'en'],
    ['a channel without an address', () => [bare, [bare]] as const, `${DEPLOYMENT}/pl/invitations/`, 'pl'],
  ])('an invitation an operator sends is for %s, whatever channel the request names', async (_case, channels, start, language) => {
    const { adminI18nService } = h.container.cradle as unknown as {
      adminI18nService: { translate(moduleId: string, key: string, language: string): Promise<string> };
    };
    const role = await adminI18nService.translate('organizations', 'organizationRoles.member.name', language);
    const [registered, connected] = channels();
    const { organizationId } = await customer(registered, [...connected]);
    for (const requestChannel of [pl, en]) {
      const message = await invite(organizationId, requestChannel);
      expect(message?.text).toContain(start);
      expect(message?.text).toContain(role);
    }
  });

  it.each([
    ['one channel', () => pl, 'https://pl.example.test/shop/pl/newsletter/'],
    ['another channel', () => en, 'https://en.example.test/en/newsletter/'],
    ['a channel without an address', () => bare, `${DEPLOYMENT}/pl/newsletter/`],
  ])('the newsletter pages of a subscriber of %s are on its shop, whatever host is asked', async (_case, channel, start) => {
    const em = h.em();
    const subscriber = em.create(NewsletterSubscriber, {
      email: `links-newsletter-${stamp}-${seq++}@example.test`,
      salesChannelId: channel().id,
      status: 'confirmed',
    } as never) as NewsletterSubscriber;
    await em.persist(subscriber).flush();
    const optIn = new NewsletterOptInService({} as never, new NewsletterTokenHelper('test-newsletter-secret'));
    const open = async (path: string) => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/newsletter/${path}`, headers: { host: 'evil.example', origin: 'https://evil.example', 'x-forwarded-host': 'evil.example' } });
      expect(res.statusCode).toBe(302);
      return String(res.headers.location);
    };
    const token = encodeURIComponent(optIn.mintUnsubscribeToken(subscriber.id, channel().defaultLanguage as never));
    expect((await open(`unsubscribe?token=${token}`)).startsWith(`${start}unsubscribe?`)).toBe(true);
    expect(await open('confirm?token=garbage')).toBe(`${DEPLOYMENT}/newsletter/confirm?status=invalid`);
  });

  it('the newsletter pages of a subscriber whose channel was deleted are on the default shop', async () => {
    const em = h.em().fork();
    const channel = await em.findOneOrFail(SalesChannel, { id: defaultChannelId });
    const setAddress = (address: string) =>
      h.settings.adminService.setValueForSubset('sales_channels.storefront_url', [channel.code], address, null, { actorAdminUserId: null });
    const subscriber = em.create(NewsletterSubscriber, {
      email: `links-newsletter-${stamp}-${seq++}@example.test`,
      salesChannelId: '00000000-0000-4000-8000-00000000dead',
      status: 'pending',
    } as never) as NewsletterSubscriber;
    await em.persist(subscriber).flush();
    const optIn = new NewsletterOptInService(
      { get: async () => 24 } as never,
      new NewsletterTokenHelper('test-newsletter-secret'),
    );
    const confirm = encodeURIComponent(optIn.confirmToken({ subscriberId: subscriber.id, signupId: null, language: null, expiresAt: Math.floor(Date.now() / 1000) + 3600 }));
    const unsubscribe = encodeURIComponent(optIn.mintUnsubscribeToken(subscriber.id, 'pl-PL'));
    await setAddress('https://default.example.test');
    try {
      for (const [path, page] of [[`confirm?token=${confirm}`, 'confirm?status=ok'], [`unsubscribe?token=${unsubscribe}`, 'unsubscribe?token=']] as const) {
        const res = await h.app.inject({ method: 'GET', url: `/api/v1/newsletter/${path}` });
        expect(res.statusCode, res.body).toBe(302);
        expect(String(res.headers.location)).toMatch(/^https:\/\/default\.example\.test\//);
        expect(String(res.headers.location)).toContain(`/newsletter/${page}`);
      }
    } finally {
      await setAddress('');
    }
  });
});
