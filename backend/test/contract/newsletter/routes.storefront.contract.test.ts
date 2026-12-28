import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  newsletterConsentDefinitionListResponseSchema,
  newsletterConsentDefinitionSchema,
  newsletterStatusResponseSchema,
  newsletterSubscribeResponseSchema,
  publicNewsletterConsentsResponseSchema,
  type InlineRichText,
} from '@endora-commerce/contracts';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { followConfirmationLink } from '../../helpers/newsletter-consents.js';
import { channelUrlLanguages } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { NewsletterTokenHelper, clickDestinationHash } from '../../../../packages/modules/newsletter/src/backend/services/token.helper.js';

const ADMIN_COOKIE = { b2b_session: 'stub-admin-session' };

/** The key the test harness pins newsletter links to (`newsletterTokenSecret` in `test-server.ts`). */
const HARNESS_NEWSLETTER_TOKEN_SECRET = 'test-newsletter-secret';

/**
 * HTTP-level contract for the public newsletter routes (feature 048, US1),
 * exercised through the real Fastify server + module wiring.
 */
/** Every public subscribe of this file gives the seeded default, which is required on every channel (feature 196). */
const MARKETING = ['newsletter_marketing'];

describe('Newsletter storefront routes (feature 048)', () => {
  let h: BackendServerHandle;
  const mailer = new InMemoryMailer();

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('reports module status with the per-channel opt-in mode', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/newsletter/status?channel=default' });
    expect(res.statusCode).toBe(200);
    const body = newsletterStatusResponseSchema.parse(res.json().data);
    expect(body.enabled).toBe(true);
    expect(['single', 'double']).toContain(body.optInMode);
  });

  it('subscribes a valid email and returns a status', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/newsletter/subscribe',
      payload: { email: 'contract@example.com', channelCode: 'default', consents: MARKETING },
    });
    expect(res.statusCode).toBe(200);
    const body = newsletterSubscribeResponseSchema.parse(res.json().data);
    expect(['pending', 'active']).toContain(body.status);
  });

  it('rejects an unknown sales channel with 400', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/newsletter/subscribe',
      payload: { email: 'x@example.com', channelCode: 'no-such-channel', consents: MARKETING },
    });
    expect(res.statusCode).toBe(400);
  });

  it('returns a GIF for the open-tracking pixel even with a bad token', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/newsletter/open.gif?token=bad-token' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('image/gif');
  });

  it('answers a click link whose token does not verify 410, without redirecting', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/newsletter/click?token=garbage&u=${encodeURIComponent('https://elsewhere.example/')}`,
    });
    expect(res.statusCode).toBe(410);
    expect(res.headers.location).toBeUndefined();
  });

  it('redirects a signed click link to its destination on the platform server', async () => {
    // A signed click token is longer than the router's default 100-character
    // path-parameter limit; carried in the query string it reaches the handler.
    const destination = 'https://shop.test/deal?utm_source=newsletter';
    const tokens = new NewsletterTokenHelper(HARNESS_NEWSLETTER_TOKEN_SECRET);
    const token = tokens.mint(
      'click',
      { id: '00000000-0000-4000-8000-000000000001', linkId: 'link-1', urlHash: clickDestinationHash(destination) },
      3600,
    );
    expect(token.length).toBeGreaterThan(100);
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/newsletter/click?token=${encodeURIComponent(token)}&u=${encodeURIComponent(destination)}`,
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(destination);
  });

  describe('in the browser of a signed-in customer who does not own the subscriber', () => {
    const cookies = { b2b_session: 'stub-customer-session' };
    const mint = (purpose: 'unsubscribe' | 'click', claims: { id: string }) =>
      new NewsletterTokenHelper(HARNESS_NEWSLETTER_TOKEN_SECRET).mint(purpose, claims, 3600);
    const signedUp = async (name: string): Promise<string> => {
      const email = `${name}-${Date.now()}@example.test`;
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/newsletter/subscribe',
        payload: { email, channelCode: 'default', consents: MARKETING },
      });
      expect(res.statusCode, res.body).toBe(200);
      return email;
    };
    const row = async (email: string) => {
      const rows = (await h
        .em()
        .getConnection()
        .execute('select id, status, customer_account_id from newsletter_subscribers where email = ?', [email])) as Array<{
        id: string;
        status: string;
        customer_account_id: string | null;
      }>;
      expect(rows).toHaveLength(1);
      return rows[0]!;
    };

    it('the confirmation link confirms', async () => {
      const email = await signedUp('signed-in-confirm');
      await followConfirmationLink(h, email, cookies);
      expect(await row(email)).toMatchObject({ status: 'active', customer_account_id: null });
    });

    it('the unsubscribe link ends the subscription', async () => {
      const email = await signedUp('signed-in-unsubscribe');
      await followConfirmationLink(h, email);
      const { id, status } = await row(email);
      expect(status).toBe('active');
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/newsletter/unsubscribe',
        cookies,
        payload: { token: mint('unsubscribe', { id }) },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ data: { ok: true } });
      expect((await row(email)).status).toBe('unsubscribed');
    });

    it('an unsubscribe link of a subscriber that was deleted says so, whether or not the address signed up again', async () => {
      const email = await signedUp('deleted-unsubscribe');
      const token = mint('unsubscribe', { id: (await row(email)).id });
      const follow = async (value = token) => {
        const res = await h.app.inject({ method: 'POST', url: '/api/v1/newsletter/unsubscribe', payload: { token: value } });
        expect(res.statusCode, res.body).toBe(200);
        return res.json();
      };
      await h.em().getConnection().execute('delete from newsletter_subscribers where email = ?', [email]);
      const gone = await follow();
      expect(gone).toEqual({ data: { ok: false } });
      expect((await h.app.inject({ method: 'POST', url: '/api/v1/newsletter/subscribe', payload: { email, channelCode: 'default', consents: MARKETING } })).statusCode).toBeLessThan(300);
      expect(await follow()).toEqual(gone);
      expect(await follow('not-a-token')).toEqual(gone);
      expect((await row(email)).status).toBe('pending');
    });

    describe('a link in an e-mail sent long ago', () => {
      const tokens = new NewsletterTokenHelper(HARNESS_NEWSLETTER_TOKEN_SECRET);
      /** A token of a purpose, a year past the end of its own year. */
      const old = (purpose: 'confirm' | 'unsubscribe' | 'open' | 'click', id: string) =>
        encodeURIComponent(tokens.mint(purpose, { id }, -365 * 24 * 3600));
      const subscribed = async (name: string) => {
        const email = await signedUp(name);
        await followConfirmationLink(h, email);
        return { email, id: (await row(email)).id };
      };
      const press = (token: string) =>
        h.app.inject({
          method: 'POST',
          url: `/api/v1/newsletter/unsubscribe?token=${token}`,
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          payload: 'List-Unsubscribe=One-Click',
        });
      const send = async (token: string) =>
        (await h.app.inject({ method: 'POST', url: '/api/v1/newsletter/unsubscribe', payload: { token: decodeURIComponent(token) } })).json();

      it('ends the subscription through the button of the mail program', async () => {
        const { email, id } = await subscribed('old-button');
        expect((await press(old('unsubscribe', id))).statusCode).toBe(200);
        expect((await row(email)).status).toBe('unsubscribed');
      });

      it('opens the page as a valid link, and ends the subscription from it', async () => {
        const { email, id } = await subscribed('old-page');
        const opened = await h.app.inject({ method: 'GET', url: `/api/v1/newsletter/unsubscribe?token=${old('unsubscribe', id)}` });
        const page = new URL(opened.headers.location as string).searchParams;
        expect(page.get('valid')).toBe('true');
        expect(await send(encodeURIComponent(page.get('token')!))).toEqual({ data: { ok: true } });
        expect((await row(email)).status).toBe('unsubscribed');
      });

      it('does not confirm a sign-up, count an open or follow a click any more', async () => {
        const email = await signedUp('old-confirm');
        const { id } = await row(email);
        await h.app.inject({ method: 'GET', url: `/api/v1/newsletter/confirm?token=${old('confirm', id)}` });
        expect((await row(email)).status).toBe('pending');
        const click = await h.app.inject({ method: 'GET', url: `/api/v1/newsletter/click?token=${old('click', id)}` });
        expect(click.statusCode).toBe(410);
        expect(tokens.verify(decodeURIComponent(old('open', id)), 'open')).toBeNull();
      });

      it.each(['confirm', 'open', 'click'] as const)('is not ended by a token for another purpose (%s)', async (purpose) => {
        const { email, id } = await subscribed(`old-other-${purpose}`);
        for (const token of [old(purpose, id), encodeURIComponent(tokens.mint(purpose, { id }, 3600))]) {
          await press(token);
          expect(await send(token)).toEqual({ data: { ok: false } });
        }
        expect((await row(email)).status).toBe('active');
      });
    });

    describe('the one-click unsubscribe of a mail program (issue #3175)', () => {
      const FORM = 'application/x-www-form-urlencoded';
      const MULTIPART =
        '--b\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--b--\r\n';
      const address = (token: string) => `/api/v1/newsletter/unsubscribe?token=${encodeURIComponent(token)}`;
      const press = (token: string, contentType = FORM, payload = 'List-Unsubscribe=One-Click') =>
        h.app.inject({ method: 'POST', url: address(token), headers: { 'content-type': contentType }, payload });
      const active = async (name: string) => {
        const email = await signedUp(name);
        await followConfirmationLink(h, email);
        return { email, token: mint('unsubscribe', { id: (await row(email)).id }) };
      };

      it.each([
        ['a form', FORM, 'List-Unsubscribe=One-Click'],
        ['a multipart form', 'multipart/form-data; boundary=b', MULTIPART],
      ])('ends the subscription for %s, and answers a repeat the same', async (_name, contentType, payload) => {
        const { email, token } = await active(`one-click-${contentType.length}`);
        const first = await press(token, contentType, payload);
        expect(first.statusCode, first.body).toBe(200);
        expect((await row(email)).status).toBe('unsubscribed');
        const again = await press(token, contentType, payload);
        expect([again.statusCode, again.body]).toEqual([200, first.body]);
      });

      it('answers an unknown link, and one of a deleted subscriber, as a valid one', async () => {
        const { email, token } = await active('one-click-neutral');
        const refused = [await press('not-a-token'), await press(mint('unsubscribe', { id: randomUUID() }))];
        expect((await row(email)).status).toBe('active');
        const valid = await press(token);
        for (const answer of refused) expect([answer.statusCode, answer.body]).toEqual([valid.statusCode, valid.body]);
      });

      it('changes nothing when the same address is only opened', async () => {
        const { email, token } = await active('one-click-get');
        expect((await h.app.inject({ method: 'GET', url: address(token) })).statusCode).toBe(302);
        expect((await row(email)).status).toBe('active');
      });

      it('writes neither the token nor the address of the person into the audit log', async () => {
        const { email, token } = await active('one-click-audit');
        const { id } = await row(email);
        await press(token);
        const rows = (await h.em().getConnection().execute('select * from audit_log_entries where object_id = ?', [id])) as Array<{
          action: string;
        }>;
        expect(rows.map((entry) => entry.action)).toContain('newsletter_subscriber.unsubscribe');
        expect(JSON.stringify(rows)).not.toContain(token);
        expect(JSON.stringify(rows)).not.toContain(email);
      });
    });

    it('a click is counted', async () => {
      const email = await signedUp('signed-in-click');
      const { id } = await row(email);
      const connection = h.em().getConnection();
      const sendId = randomUUID();
      await connection.execute(
        `insert into newsletter_send_records (id, subscriber_id, status, created_at) values (?, ?, 'sent', now())`,
        [sendId, id],
      );
      await h.app.inject({ method: 'GET', url: `/api/v1/newsletter/click?token=${encodeURIComponent(mint('click', { id: sendId }))}`, cookies });
      const [record] = (await connection.execute('select click_count from newsletter_send_records where id = ?', [sendId])) as Array<{
        click_count: number;
      }>;
      expect(record?.click_count).toBe(1);
    });
  });

  // Issue #470 (D-288) — a subscriber is `@CustomerScoped`; the platform audit
  // log is read without that reach, so its entries name, never the address nor a
  // reason typed in free text.
  it('keeps the e-mail address and the unsubscribe reason out of the audit log', async () => {
    const email = `s470-${Date.now()}@example.test`;
    const subscribed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/newsletter/subscribe',
      payload: { email, channelCode: 'default', consents: MARKETING },
    });
    expect(subscribed.statusCode, subscribed.body).toBeLessThan(300);
    await followConfirmationLink(h, email);
    const [subscriber] = (await h.em().getConnection().execute(
      `select id, version from newsletter_subscribers where email = ?`,
      [email],
    )) as Array<{ id: string; version: number }>;
    if (!subscriber) throw new Error('the subscribe call stored no subscriber');
    const admin = { b2b_session: 'stub-admin-session' };
    const unsubscribed = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/newsletter/subscribers/${subscriber.id}/unsubscribe`,
      cookies: admin,
      payload: { reason: 'S470-REASON moved abroad', expectedVersion: Number(subscriber.version) },
    });
    expect(unsubscribed.statusCode, unsubscribed.body).toBe(200);
    const removed = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/newsletter/subscribers/${subscriber.id}`, cookies: admin });
    expect(removed.statusCode, removed.body).toBe(204);

    const rows = (await h.em().getConnection().execute(
      `select "action", "state_before", "state_after" from "audit_log_entries" where "object_id" = ? order by "acted_at"`,
      [subscriber.id],
    )) as Array<{ action: string; state_before: unknown; state_after: unknown }>;
    expect(rows.map((row) => row.action)).toEqual(
      expect.arrayContaining(['newsletter_subscriber.subscribe', 'newsletter_subscriber.unsubscribe', 'newsletter_subscriber.delete']),
    );
    const states = JSON.stringify(rows.map((row) => [row.state_before, row.state_after]));
    expect(states).not.toContain(email);
    expect(states).not.toContain('S470');
    expect(rows.find((row) => row.action === 'newsletter_subscriber.unsubscribe')?.state_after).toEqual({
      status: 'unsubscribed',
      hasReason: true,
      withdrawnConsentCount: 1,
    });
  });

  // Feature 167 (US6, FR-034) — the storefront pages a confirm or unsubscribe link
  // lands on carry the subscriber's channel language prefix (its default language:
  // a subscriber records no language).
  it('redirects confirm and unsubscribe to the prefixed storefront pages of the subscriber channel', async () => {
    const email = `lang-path-${Date.now()}@example.com`;
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/newsletter/subscribe',
      payload: { email, channelCode: 'default', consents: MARKETING },
    });
    // Read by SQL: the entity class is the package's, taken from no source path here.
    const [subscriber] = (await h.em().getConnection().execute(
      `select id from newsletter_subscribers where email = ?`,
      [email],
    )) as Array<{ id: string }>;
    if (!subscriber) throw new Error('the subscribe call stored no subscriber');
    const channel = (await h.em().findOne(SalesChannel, { code: 'default' }))!;
    const main = channelUrlLanguages(channel).find((l) => l.isDefault)!;
    const prefix = main.prefixed ? `/${main.prefix}` : '';
    const tokens = new NewsletterTokenHelper(HARNESS_NEWSLETTER_TOKEN_SECRET);

    const confirm = await h.app.inject({
      method: 'GET',
      url: `/api/v1/newsletter/confirm?token=${encodeURIComponent(tokens.mint('confirm', { id: subscriber.id }, 3600))}`,
    });
    expect(new URL(confirm.headers.location as string).pathname).toBe(`${prefix}/newsletter/confirm`);

    const unsubscribe = await h.app.inject({
      method: 'GET',
      url: `/api/v1/newsletter/unsubscribe?token=${encodeURIComponent(tokens.mint('unsubscribe', { id: subscriber.id }, 3600))}`,
    });
    expect(new URL(unsubscribe.headers.location as string).pathname).toBe(`${prefix}/newsletter/unsubscribe`);

    // An invalid token names no subscriber, so no channel: the logical path.
    const invalid = await h.app.inject({ method: 'GET', url: '/api/v1/newsletter/confirm?token=bad' });
    expect(new URL(invalid.headers.location as string).pathname).toBe('/newsletter/confirm');
  });

  // Feature 169 (US7, FR-026, T173) — a public sign-up with subscriber attributes
  // keeps only the values whose type matches the field; the others are dropped,
  // never refused (the admin create and the self subscribe share the merge).
  it('stores only the type-correct custom-field values of a public sign-up', async () => {
    const connection = h.em().getConnection();
    const fields = [
      ['c169_age', 'number'],
      ['c169_vip', 'boolean'],
      ['c169_born', 'date'],
      ['c169_company', 'text'],
    ] as const;
    for (const [key, type] of fields) {
      await connection.execute(
        `insert into newsletter_custom_fields (id, key, label, type, created_at, updated_at)
         values (gen_random_uuid(), ?, ?, ?, now(), now()) on conflict (key) do nothing`,
        [key, key, type],
      );
    }
    const email = `attributes-${Date.now()}@example.com`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/newsletter/subscribe',
      payload: {
        email,
        channelCode: 'default',
        consents: MARKETING,
        customFields: {
          c169_age: 'abc',
          c169_vip: true,
          c169_born: '2026-13-40',
          c169_company: 'Acme',
          c169_unknown: 'dropped',
        },
      },
    });
    expect(res.statusCode).toBe(200);
    await followConfirmationLink(h, email);
    const [row] = (await connection.execute(
      `select custom_fields from newsletter_subscribers where email = ?`,
      [email],
    )) as Array<{ custom_fields: Record<string, unknown> | string }>;
    if (!row) throw new Error('the subscribe call stored no subscriber');
    const stored = typeof row.custom_fields === 'string' ? JSON.parse(row.custom_fields) : row.custom_fields;
    expect(stored).toEqual({ c169_vip: true, c169_company: 'Acme' });
  });
});

/**
 * `specs/196-newsletter-consents/` T072 (US1-1 – US1-5, FR-008 – FR-010) — the
 * public subscribe is held to the channel's required consents and records the
 * given ones with the text the server showed. The definitions here are bound to
 * a channel of this file's own, so no other file's subscribe meets them.
 */
describe('Newsletter public subscribe — consents (feature 196)', () => {
  let h: BackendServerHandle;
  const mailer = new InMemoryMailer();
  const stamp = Date.now();
  const channelCode = `s196c-${stamp}`.slice(0, 32);
  const codes = {
    marketing: `s196c_mkt_${stamp}`,
    privacy: `s196c_pp_${stamp}`,
    inactive: `s196c_off_${stamp}`,
    elsewhere: `s196c_other_${stamp}`,
  };
  const emails: string[] = [];
  const subscribedEvents: string[] = [];
  let off: () => void = () => undefined;
  let channelId: string;
  let defaultLanguage: string;

  const doc = (words: string): InlineRichText => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }],
  });

  /**
   * A subscribe as the storefront sends it: the request's channel in the
   * `x-sales-channel` header, which is the channel the consents are checked
   * against, and the same code in `channelCode`, which attributes the subscriber.
   */
  async function subscribe(payload: Record<string, unknown>, options: { requestChannel?: string | null } = {}) {
    const email = `s196c-${emails.length}-${stamp}@example.test`;
    emails.push(email);
    const requestChannel = options.requestChannel === undefined ? channelCode : options.requestChannel;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/newsletter/subscribe',
      ...(requestChannel === null ? {} : { headers: { 'x-sales-channel': requestChannel } }),
      payload: { email, channelCode, ...payload },
    });
    return { email, res };
  }

  async function count(sql: string, params: unknown[] = []): Promise<number> {
    const [row] = (await h.em().getConnection().execute(sql, params)) as Array<{ n: number | string }>;
    if (!row) throw new Error(`a count answered no row: ${sql}`);
    return Number(row.n);
  }

  /** The required codes on this file's channel, in the order the server resolves them. */
  async function requiredInOrder(): Promise<string[]> {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/newsletter/consents',
      headers: { 'x-sales-channel': channelCode },
    });
    expect(res.statusCode, res.body).toBe(200);
    return publicNewsletterConsentsResponseSchema
      .parse(res.json().data)
      .items.filter((item) => item.required)
      .map((item) => item.code);
  }

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    off = h.eventBus.on('newsletter.subscribed.v1' as never, ((payload: { email: string }) => {
      subscribedEvents.push(payload.email);
    }) as never);
    const list = newsletterConsentDefinitionListResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: '/api/v1/admin/newsletter/consents', cookies: ADMIN_COOKIE })).json().data,
    );
    defaultLanguage = list.defaultLanguage;
    const em = h.em();
    const channel = em.create(SalesChannel, {
      code: channelCode,
      name: { en: 'S196 consents' },
      defaultLanguage: 'en',
      defaultCurrency: 'EUR',
      languages: ['en'],
      currencies: ['EUR'],
      active: true,
      systemDefault: false,
      version: 1,
    });
    await em.persist(channel).flush();
    channelId = channel.id;
    const create = async (payload: Record<string, unknown>) => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/newsletter/consents',
        cookies: ADMIN_COOKIE,
        payload,
      });
      expect(res.statusCode, res.body).toBe(201);
      return newsletterConsentDefinitionSchema.parse(res.json().data);
    };
    const texts = (words: string) => ({ [defaultLanguage]: doc(`${words} EN`), 'pl-PL': doc(`${words} PL`) });
    await create({ code: codes.marketing, type: 'marketing', required: true, texts: texts('Marketing'), salesChannelIds: [channelId] });
    await create({ code: codes.privacy, type: 'privacy', required: true, texts: texts('Privacy'), salesChannelIds: [channelId] });
    await create({ code: codes.inactive, type: 'terms', active: false, texts: texts('Off'), salesChannelIds: [channelId] });
    const defaultChannel = (await em.findOneOrFail(SalesChannel, { code: 'default' })).id;
    await create({ code: codes.elsewhere, type: 'terms', texts: texts('Elsewhere'), salesChannelIds: [defaultChannel] });
  });

  afterAll(async () => {
    off();
    const connection = h.em().getConnection();
    if (emails.length > 0) {
      await connection.execute(`delete from newsletter_subscribers where email in (${emails.map(() => '?').join(', ')})`, emails);
    }
    const all = Object.values(codes);
    await connection.execute(`delete from newsletter_consent_definitions where code in (${all.map(() => '?').join(', ')})`, all);
    await connection.execute(`delete from sales_channels where id = ?`, [channelId]);
    await teardownBackendServer(h);
  });

  async function nothingWrittenFor(email: string, before: { audit: number; outbox: number }): Promise<void> {
    expect(await count(`select count(*) as n from newsletter_subscribers where email = ?`, [email])).toBe(0);
    expect(
      await count(
        `select count(*) as n from newsletter_subscriber_consents c join newsletter_subscribers s on s.id = c.subscriber_id where s.email = ?`,
        [email],
      ),
    ).toBe(0);
    expect(await count(`select count(*) as n from audit_log_entries where action like 'newsletter_subscriber.%'`)).toBe(before.audit);
    expect(await count(`select count(*) as n from command_outbox where action like 'newsletter_subscriber.%'`)).toBe(before.outbox);
    expect(subscribedEvents).not.toContain(email);
    expect(mailer.sent.filter((message) => message.to === email)).toEqual([]);
  }

  async function writes(): Promise<{ audit: number; outbox: number }> {
    return {
      audit: await count(`select count(*) as n from audit_log_entries where action like 'newsletter_subscriber.%'`),
      outbox: await count(`select count(*) as n from command_outbox where action like 'newsletter_subscriber.%'`),
    };
  }

  it('refuses a submission with none of the required consents 422, naming every one in definition order (US1-1)', async () => {
    const required = await requiredInOrder();
    expect(required).toEqual(expect.arrayContaining(['newsletter_marketing', codes.marketing, codes.privacy]));
    const before = await writes();
    const { email, res } = await subscribe({});
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error).toMatchObject({
      code: 'NEWSLETTER_CONSENT_REQUIRED',
      details: { missingConsentCodes: required },
    });
    expect(Object.keys(res.json().error.details)).toEqual(['missingConsentCodes']);
    await nothingWrittenFor(email, before);
  });

  it('names only the code that is missing (US1-2)', async () => {
    const before = await writes();
    const { email, res } = await subscribe({ consents: ['newsletter_marketing', codes.marketing] });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.details).toEqual({ missingConsentCodes: [codes.privacy] });
    await nothingWrittenFor(email, before);
  });

  it('checks the consents against the resolved request channel, never the body\u2019s `channelCode` (Principle XII)', async () => {
    // The body names this file's channel, the request resolves the default one:
    // the default channel's required set applies, as `GET /consents` shows it.
    const accepted = await subscribe({ consents: ['newsletter_marketing'] }, { requestChannel: null });
    expect(accepted.res.statusCode, accepted.res.body).toBe(200);

    // The body names the default channel, the request resolves this file's
    // channel: its required set applies, whatever the body says.
    const before = await writes();
    const email = `s196c-${emails.length}-${stamp}@example.test`;
    emails.push(email);
    const refused = await h.app.inject({
      method: 'POST',
      url: '/api/v1/newsletter/subscribe',
      headers: { 'x-sales-channel': channelCode },
      payload: { email, channelCode: 'default', consents: ['newsletter_marketing'] },
    });
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json().error.details).toEqual({ missingConsentCodes: [codes.marketing, codes.privacy] });
    await nothingWrittenFor(email, before);
  });

  it('records the consents in the channel of the request, never the one in `channelCode` (issue #3176)', async () => {
    const consentChannels = async (email: string) => {
      await followConfirmationLink(h, email);
      const rows = (await h.em().getConnection().execute(
        `select distinct c.sales_channel_id from newsletter_subscriber_consents c
           join newsletter_subscribers s on s.id = c.subscriber_id where s.email = ?`,
        [email],
      )) as Array<{ sales_channel_id: string | null }>;
      return rows.map((row) => row.sales_channel_id);
    };
    const { id: defaultId } = await h.em().findOneOrFail(SalesChannel, { code: 'default' });

    const onDefault = await subscribe({ consents: ['newsletter_marketing'] }, { requestChannel: 'default' });
    expect(onDefault.res.statusCode, onDefault.res.body).toBe(200);
    expect(await consentChannels(onDefault.email)).toEqual([defaultId]);

    const onThis = await subscribe({
      channelCode: 'default',
      consents: ['newsletter_marketing', codes.marketing, codes.privacy],
    });
    expect(onThis.res.statusCode, onThis.res.body).toBe(200);
    expect(await consentChannels(onThis.email)).toEqual([channelId]);
  });

  it('records one consent per given applicable code, in the request language, with the server\u2019s text (US1-3, US1-4, US1-5)', async () => {
    const { email, res } = await subscribe({
      consents: ['newsletter_marketing', codes.marketing, codes.privacy, codes.privacy, codes.inactive, codes.elsewhere, 'no_such_code', 'Not A Code'],
      language: 'pl-PL',
      source: 'cms-block',
      text: 'I agree to everything',
      label: 'forged',
      given: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    await followConfirmationLink(h, email);
    const records = (await h.em().getConnection().execute(
      `select c.code, c.type, c.text, c.language, c.source, c.granted_at, c.withdrawn_at, s.consent_at
         from newsletter_subscriber_consents c join newsletter_subscribers s on s.id = c.subscriber_id
        where s.email = ? order by c.code`,
      [email],
    )) as Array<Record<string, unknown>>;
    expect(records.map((row) => row['code']).sort()).toEqual([codes.marketing, codes.privacy, 'newsletter_marketing'].sort());
    for (const row of records) {
      expect(row['language']).toBe('pl-PL');
      expect(row['source']).toBe('cms-block');
      expect(row['withdrawn_at']).toBeNull();
      expect(new Date(row['granted_at'] as string).getTime()).toBe(new Date(row['consent_at'] as string).getTime());
    }
    const privacy = records.find((row) => row['code'] === codes.privacy)!;
    expect(privacy['type']).toBe('privacy');
    expect(JSON.stringify(privacy['text'])).toContain('Privacy PL');
    expect(JSON.stringify(records)).not.toContain('I agree to everything');
    expect(JSON.stringify(records)).not.toContain('forged');

    const granted = (await h.em().getConnection().execute(
      `select code from newsletter_consent_definitions where code in (?, ?, ?) and first_granted_at is not null order by code`,
      [codes.marketing, codes.privacy, codes.inactive],
    )) as Array<{ code: string }>;
    expect(granted.map((row) => row.code)).toEqual([codes.marketing, codes.privacy].sort());

    const audit = (await h.em().getConnection().execute(
      `select state_after from audit_log_entries a join newsletter_subscribers s on s.id::text = a.object_id::text
        where s.email = ? and a.action = 'newsletter_subscriber.subscribe'`,
      [email],
    )) as Array<{ state_after: Record<string, unknown> }>;
    expect(audit).toHaveLength(1);
    expect(audit[0]!.state_after).toMatchObject({
      consentSource: 'cms-block',
      consentCodes: [codes.marketing, codes.privacy, 'newsletter_marketing'].sort(),
    });
    expect(JSON.stringify(audit)).not.toContain(email);
    expect(JSON.stringify(audit)).not.toContain('Privacy PL');
  });

  it('keeps the contact form\u2019s subscriber source and records its consents as `cms-block`', async () => {
    const { email, res } = await subscribe({
      consents: ['newsletter_marketing', codes.marketing, codes.privacy],
      source: 'cms-contact-form',
    });
    expect(res.statusCode, res.body).toBe(200);
    await followConfirmationLink(h, email);
    const rows = (await h.em().getConnection().execute(
      `select distinct s.source as subscriber_source, c.source as consent_source from newsletter_subscriber_consents c
         join newsletter_subscribers s on s.id = c.subscriber_id where s.email = ?`,
      [email],
    )) as Array<{ subscriber_source: string; consent_source: string }>;
    expect(rows).toEqual([{ subscriber_source: 'cms-contact-form', consent_source: 'cms-block' }]);
  });

  it('records a signup source outside the first-party set as `storefront`', async () => {
    const { email, res } = await subscribe({
      consents: ['newsletter_marketing', codes.marketing, codes.privacy],
      source: 'partner-widget',
    });
    expect(res.statusCode, res.body).toBe(200);
    await followConfirmationLink(h, email);
    const rows = (await h.em().getConnection().execute(
      `select distinct c.source, c.language from newsletter_subscriber_consents c
         join newsletter_subscribers s on s.id = c.subscriber_id where s.email = ?`,
      [email],
    )) as Array<{ source: string; language: string }>;
    // No language sent: the platform default's text, and that language recorded.
    expect(rows).toEqual([{ source: 'storefront', language: defaultLanguage }]);
  });
});
