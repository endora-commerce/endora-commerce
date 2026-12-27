import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';

import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { uniqueNip } from '../../helpers/polish-tax-id.js';

/**
 * The three e-mails a company registration can send — verify the address, confirm the request to
 * join, and "this tax ID already has an account" — go out on the sales channel and in the language
 * of the request, as the password reset does. They named neither, so every one was written in the
 * system-default channel's default language: a visitor who registered on an English page got a
 * Polish message whose link opened an English page.
 *
 * The harness' system-default channel is en-US, so the Polish cases are the ones that tell.
 */

const POLICY = 'organizations.registration.conflict_policy';
const ORIGIN = 'https://second-shop.example.test';

interface SentMessage {
  to: string;
  subject?: string;
  text?: string;
}

describe('organizations — the registration e-mails follow the request', () => {
  let h: BackendServerHandle;
  let channel: SalesChannel;
  const sent: SentMessage[] = [];
  const stamp = Date.now().toString().slice(-7);
  let seq = 0;

  const setPolicy = (value: 'refuse' | 'join_request') =>
    h.settings.adminService.setValueForAllChannels(POLICY, value, null, { actorAdminUserId: null });

  beforeAll(async () => {
    h = await setupBackendServer({
      organizationsMailer: {
        send: async (message: SentMessage) => {
          sent.push(message);
          return { status: 'sent' as const };
        },
      } as never,
    });
    const em = h.em().fork();
    channel = em.create(SalesChannel, {
      code: `reg_mail_${stamp}`,
      name: { 'en-US': 'Second shop', 'pl-PL': 'Drugi sklep' },
      defaultLanguage: 'pl-PL',
      languages: ['pl-PL', 'en-US'],
      defaultCurrency: 'PLN',
      currencies: ['PLN'],
    });
    await em.persist(channel).flush();
    await h.salesChannels.cache.invalidateAll();
    await h.settings.adminService.setValueForSubset('sales_channels.storefront_url', [channel.code], ORIGIN, null, { actorAdminUserId: null });
  });

  afterAll(async () => {
    await setPolicy('refuse');
    await teardownBackendServer(h);
  });

  beforeEach(() => {
    sent.length = 0;
  });

  async function registerIn(acceptLanguage: string | undefined, taxId = `PL${uniqueNip()}`): Promise<SentMessage> {
    const n = seq++;
    const email = `reg-mail-${stamp}-${n}@example.test`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      headers: { 'x-sales-channel': channel.code, ...(acceptLanguage ? { 'accept-language': acceptLanguage } : {}) },
      payload: {
        organization: {
          name: `Registration Mail ${stamp} ${n}`,
          taxId,
          registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
        },
        firstUser: { email, password: 'a-very-strong-password-mail!', firstName: 'Ola', lastName: 'Testowa' },
        acceptedTermsVersion: '1.0.0',
      },
    });
    expect(res.statusCode, res.body).toBe(202);
    const mine = sent.filter((message) => message.to === email);
    expect(mine).toHaveLength(1);
    return mine[0]!;
  }

  const takenTaxId = async () => (await seedAdHocOrganization(h.em().fork(), `Registration Mail Taken ${stamp} ${seq++}`)).taxId!;

  it.each([
    ['pl-PL', 'Zweryfikuj swój adres e-mail', '/pl/verify?token='],
    ['en-US', 'Verify your email', '/en/verify?token='],
    ['fr-FR', 'Zweryfikuj swój adres e-mail', '/pl/verify?token='],
    [undefined, 'Zweryfikuj swój adres e-mail', '/pl/verify?token='],
  ])('a new company, %s: "%s", and a link into the channel\'s own shop', async (language, subject, path) => {
    const message = await registerIn(language);
    expect(message.subject).toContain(subject);
    expect(message.text).toContain(`${ORIGIN}${path}`);
  });

  it.each([
    ['pl-PL', 'Twoja rejestracja firmy'],
    ['en-US', 'Your registration of'],
  ])('a tax ID that is taken, %s: "%s"', async (language, subject) => {
    await setPolicy('refuse');
    expect((await registerIn(language, await takenTaxId())).subject).toContain(subject);
  });

  it.each([
    ['pl-PL', 'Potwierdź adres e-mail', '/pl/'],
    ['en-US', 'Confirm your email', '/en/'],
  ])('a request to join, %s: "%s"', async (language, subject, prefix) => {
    await setPolicy('join_request');
    const message = await registerIn(language, await takenTaxId());
    expect(message.subject).toContain(subject);
    expect(message.text).toContain(`${ORIGIN}${prefix}`);
  });
});
