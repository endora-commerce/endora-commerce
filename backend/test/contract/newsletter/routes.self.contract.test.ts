import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  newsletterConsentDefinitionListResponseSchema,
  newsletterConsentDefinitionSchema,
  selfNewsletterStatusSchema,
  type InlineRichText,
} from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { followConfirmationLink } from '../../helpers/newsletter-consents.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { assignOrganizationChannels } from '../../helpers/sales-channel-access.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };

/**
 * HTTP-level contract for the authenticated customer newsletter routes
 * (feature 048, US9), exercised through the real server + customer guard.
 */
describe('Newsletter self-service routes (feature 048)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('requires a customer session', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/me/newsletter' });
    expect([401, 403]).toContain(res.statusCode);
  });

  it('reports status, subscribes, and unsubscribes the signed-in customer', async () => {
    const before = await h.app.inject({ method: 'GET', url: '/api/v1/me/newsletter', cookies: CUSTOMER });
    expect(before.statusCode).toBe(200);
    const status = selfNewsletterStatusSchema.parse(before.json().data);
    expect(status.canManage).toBe(true);

    const sub = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/newsletter/subscribe',
      cookies: CUSTOMER,
      payload: { consents: ['newsletter_marketing'] },
    });
    expect(sub.statusCode, sub.body).toBe(200);

    // Double opt-in (the channel default) creates a pending subscriber, so the
    // customer is now on the list even though `subscribed` (active-only) is false.
    const after = await h.app.inject({ method: 'GET', url: '/api/v1/me/newsletter', cookies: CUSTOMER });
    expect(['pending', 'active']).toContain(selfNewsletterStatusSchema.parse(after.json().data).status);

    const unsub = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/newsletter/unsubscribe',
      cookies: CUSTOMER,
      payload: { reason: 'contract test' },
    });
    expect(unsub.statusCode).toBe(200);
  });

  // `specs/196-newsletter-consents/` T073 (US6-4, FR-008) — the account page's
  // subscribe is held to the required consents of the request's resolved channel
  // (no header: the system default) and records them with source `account`.
  describe('consents (feature 196)', () => {
    const stamp = Date.now();
    const channelCode = `s196s-${stamp}`.slice(0, 32);
    const here = `s196s_here_${stamp}`;
    const elsewhere = `s196s_elsewhere_${stamp}`;
    let otherChannelId: string;

    const doc = (words: string): InlineRichText => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }],
    });

    beforeAll(async () => {
      const list = newsletterConsentDefinitionListResponseSchema.parse(
        (await h.app.inject({ method: 'GET', url: '/api/v1/admin/newsletter/consents', cookies: ADMIN })).json().data,
      );
      const em = h.em();
      const systemDefault = await em.findOneOrFail(SalesChannel, { systemDefault: true });
      const other = em.create(SalesChannel, {
        code: channelCode,
        name: { en: 'S196 self' },
        defaultLanguage: 'en',
        defaultCurrency: 'EUR',
        languages: ['en'],
        currencies: ['EUR'],
        active: true,
        systemDefault: false,
        version: 1,
      });
      await em.persist(other).flush();
      otherChannelId = other.id;
      for (const [code, channelId] of [
        [here, systemDefault.id],
        [elsewhere, otherChannelId],
      ] as const) {
        const created = await h.app.inject({
          method: 'POST',
          url: '/api/v1/admin/newsletter/consents',
          cookies: ADMIN,
          payload: {
            code,
            type: 'terms',
            required: true,
            texts: { [list.defaultLanguage]: doc(`Terms ${code}`) },
            salesChannelIds: [channelId],
          },
        });
        expect(created.statusCode, created.body).toBe(201);
        newsletterConsentDefinitionSchema.parse(created.json().data);
      }
    });

    afterAll(async () => {
      const connection = h.em().getConnection();
      await connection.execute(`delete from newsletter_subscriber_consents where code in (?, ?)`, [here, elsewhere]);
      await connection.execute(`delete from newsletter_consent_definitions where code in (?, ?)`, [here, elsewhere]);
      await connection.execute(`delete from sales_channels where id = ?`, [otherChannelId]);
    });

    async function unsubscribe(): Promise<void> {
      const res = await h.app.inject({ method: 'POST', url: '/api/v1/me/newsletter/unsubscribe', cookies: CUSTOMER, payload: {} });
      expect(res.statusCode).toBe(200);
    }

    it('refuses a subscribe without the required consents 422, naming those of the resolved channel only, and writes nothing', async () => {
      await unsubscribe();
      const before = await h.app.inject({ method: 'GET', url: '/api/v1/me/newsletter', cookies: CUSTOMER });
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/me/newsletter/subscribe',
        cookies: CUSTOMER,
        payload: { consents: [], text: 'I agree' },
      });
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error.code).toBe('NEWSLETTER_CONSENT_REQUIRED');
      const missing = res.json().error.details.missingConsentCodes as string[];
      expect(missing).toEqual(expect.arrayContaining(['newsletter_marketing', here]));
      expect(missing).not.toContain(elsewhere);
      const after = await h.app.inject({ method: 'GET', url: '/api/v1/me/newsletter', cookies: CUSTOMER });
      expect(after.json().data).toEqual(before.json().data);
    });

    it('records the given applicable consents with source `account` and the page language', async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/me/newsletter/subscribe',
        cookies: CUSTOMER,
        payload: { consents: ['newsletter_marketing', here, elsewhere], language: 'pl-PL' },
      });
      expect(res.statusCode, res.body).toBe(200);
      const { email } = await h.em().findOneOrFail(CustomerAccount, { id: TEST_CUSTOMER_ID });
      await followConfirmationLink(h, email);
      const rows = (await h.em().getConnection().execute(
        `select c.code, c.language, c.source from newsletter_subscriber_consents c
          where c.withdrawn_at is null
            and c.subscriber_id = (select subscriber_id from newsletter_subscriber_consents where code = ? limit 1)
          order by c.code`,
        [here],
      )) as Array<{ code: string; language: string; source: string }>;
      expect(rows.map((row) => row.code).sort()).toEqual([here, 'newsletter_marketing'].sort());
      expect(rows.every((row) => row.source === 'account')).toBe(true);
      // The seeded default has Polish text; the new one falls back to the default language.
      expect(rows.find((row) => row.code === 'newsletter_marketing')?.language).toBe('pl-PL');
      expect(rows.find((row) => row.code === here)?.language).not.toBe('pl-PL');
      await unsubscribe();
      const withdrawn = (await h.em().getConnection().execute(
        `select count(*)::int as n from newsletter_subscriber_consents where code = ? and withdrawn_at is not null`,
        [here],
      )) as Array<{ n: number }>;
      expect(withdrawn[0]!.n).toBe(1);
    });

    it('records the consents in the channel of the request, whatever the body names (issue #3176)', async () => {
      await assignOrganizationChannels(h, TEST_ORGANIZATION_ID, ['default', channelCode]);
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/me/newsletter/subscribe',
        cookies: CUSTOMER,
        headers: { 'x-sales-channel': channelCode },
        payload: { channelCode: 'default', consents: ['newsletter_marketing', elsewhere] },
      });
      expect(res.statusCode, res.body).toBe(200);
      const { email } = await h.em().findOneOrFail(CustomerAccount, { id: TEST_CUSTOMER_ID });
      await followConfirmationLink(h, email);
      const rows = (await h.em().getConnection().execute(
        `select distinct sales_channel_id from newsletter_subscriber_consents
          where withdrawn_at is null and subscriber_id = (select id from newsletter_subscribers where email = ?)`,
        [email],
      )) as Array<{ sales_channel_id: string | null }>;
      expect(rows).toEqual([{ sales_channel_id: otherChannelId }]);
      await unsubscribe();
      await assignOrganizationChannels(h, TEST_ORGANIZATION_ID, ['default']);
    });
  });
});
