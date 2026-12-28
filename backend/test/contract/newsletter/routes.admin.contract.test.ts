import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  NEWSLETTER_SUBSCRIBER_CSV_COLUMNS,
  campaignDetailSchema,
  campaignGroupResponseSchema,
  newsletterConsentDefinitionListResponseSchema,
  subscriberConsentCsvEntrySchema,
  subscriberDetailSchema,
  type SubscriberDetail,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

const ADMIN = { b2b_session: 'stub-admin-session' };

/**
 * HTTP-level contract for the admin newsletter routes (feature 048, US2),
 * exercised through the real server + permission gating.
 */
describe('Newsletter admin routes (feature 048)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('requires authentication for the admin campaign list', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/newsletter/campaigns' });
    expect([401, 403]).toContain(res.statusCode);
  });

  it('creates, lists, and sends a campaign as an admin', async () => {
    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/newsletter/campaigns',
      cookies: ADMIN,
      payload: {
        name: 'Contract campaign',
        language: 'en-US',
        subject: 'Hello',
        content: { root: { props: {} }, content: [{ type: 'transactional_emails.EmailText', props: { id: 'b', text: 'Hi' } }], zones: {} },
        targetType: 'all',
      },
    });
    expect(create.statusCode).toBe(201);
    const campaign = campaignDetailSchema.parse(create.json().data);
    expect(campaign.status).toBe('draft');

    const list = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/newsletter/campaigns',
      cookies: ADMIN,
    });
    expect(list.statusCode).toBe(200);
    const items = list.json().data.items as Array<{ id: string }>;
    expect(items.some((c) => c.id === campaign.id)).toBe(true);

    // The console provider is configured by default, so send dispatches inline.
    const send = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/newsletter/campaigns/${campaign.id}/send`,
      cookies: ADMIN,
      payload: { expectedVersion: campaign.version },
    });
    expect(send.statusCode).toBe(200);
    expect(campaignDetailSchema.parse(send.json().data).status).toBe('sent');
  });

  it('answers a campaign\'s manual group, gated like every read (issue #1533)', async () => {
    const email = `group-${randomUUID()}@contract.test`;
    const subscriber = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/newsletter/subscribers',
      cookies: ADMIN,
      payload: { email },
    });
    expect(subscriber.statusCode).toBe(201);
    const found = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/newsletter/subscribers?q=${encodeURIComponent(email)}`,
      cookies: ADMIN,
    });
    const member = (found.json().data.items as Array<{ id: string; email: string }>).find((s) => s.email === email)!;
    expect(member).toBeDefined();

    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/newsletter/campaigns',
      cookies: ADMIN,
      payload: {
        name: 'Group campaign',
        language: 'en-US',
        subject: 'Hello',
        content: { root: { props: {} }, content: [], zones: {} },
        targetType: 'group',
      },
    });
    const campaign = campaignDetailSchema.parse(create.json().data);
    const url = `/api/v1/admin/newsletter/campaigns/${campaign.id}/group`;

    const anonymous = await h.app.inject({ method: 'GET', url });
    expect([401, 403]).toContain(anonymous.statusCode);

    const empty = await h.app.inject({ method: 'GET', url, cookies: ADMIN });
    expect(empty.statusCode).toBe(200);
    expect(campaignGroupResponseSchema.parse(empty.json().data).items).toEqual([]);

    const put = await h.app.inject({ method: 'PUT', url, cookies: ADMIN, payload: { subscriberIds: [member.id] } });
    expect(put.statusCode).toBe(200);

    const filled = await h.app.inject({ method: 'GET', url, cookies: ADMIN });
    expect(campaignGroupResponseSchema.parse(filled.json().data).items).toEqual([
      { id: member.id, email: member.email },
    ]);

    const missing = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/newsletter/campaigns/${randomUUID()}/group`,
      cookies: ADMIN,
    });
    expect(missing.statusCode).toBe(404);
  });
});

/**
 * `specs/196-newsletter-consents/` T074 (FR-023) and T082 (FR-022, FR-024, US4) —
 * an operator-created subscriber is not held to the required set, its attested
 * codes are recorded; the detail, the `missingConsent` filter and the CSV carry
 * the evidence.
 */
describe('Newsletter admin subscribers — consents (feature 196)', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const SUBSCRIBERS = '/api/v1/admin/newsletter/subscribers';
  const emails: string[] = [];
  let defaultLanguage: string;

  const email = (label: string): string => {
    const value = `s196a-${label}-${stamp}@contract.test`;
    emails.push(value);
    return value;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    const list = newsletterConsentDefinitionListResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: '/api/v1/admin/newsletter/consents', cookies: ADMIN })).json().data,
    );
    defaultLanguage = list.defaultLanguage;
  });
  afterAll(async () => {
    if (emails.length > 0) {
      await h.em().getConnection().execute(
        `delete from newsletter_subscribers where email in (${emails.map(() => '?').join(', ')})`,
        emails,
      );
    }
    await teardownBackendServer(h);
  });

  async function create(payload: Record<string, unknown>): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url: SUBSCRIBERS, cookies: ADMIN, payload });
    expect(res.statusCode, res.body).toBe(201);
    const found = await h.app.inject({
      method: 'GET',
      url: `${SUBSCRIBERS}?q=${encodeURIComponent(payload['email'] as string)}`,
      cookies: ADMIN,
    });
    return (found.json().data.items as Array<{ id: string }>)[0]!.id;
  }

  async function detail(id: string): Promise<SubscriberDetail> {
    const res = await h.app.inject({ method: 'GET', url: `${SUBSCRIBERS}/${id}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return subscriberDetailSchema.parse(res.json().data);
  }

  it('creates a subscriber with no consent at all: not enforced, nothing recorded, consentAt stays null (FR-023)', async () => {
    const id = await create({ email: email('none') });
    const read = await detail(id);
    expect(read.consents).toEqual([]);
    expect(read.consentAt).toBeNull();
    expect(read.consentWithoutRecords).toBe(false);
  });

  it('records attested codes with source `admin` or `api`, in the platform default language, and sets consentAt', async () => {
    const asAdmin = await detail(
      await create({ email: email('admin'), source: 'admin', consents: ['newsletter_marketing', 'no_such_code'] }),
    );
    expect(asAdmin.consents).toHaveLength(1);
    expect(asAdmin.consents[0]).toMatchObject({
      code: 'newsletter_marketing',
      type: 'marketing',
      source: 'admin',
      language: defaultLanguage,
      withdrawnAt: null,
    });
    expect(asAdmin.consentAt).toBe(asAdmin.consents[0]!.grantedAt);

    const viaApi = await detail(await create({ email: email('api'), consents: ['newsletter_marketing'] }));
    expect(viaApi.consents.map((record) => record.source)).toEqual(['api']);
  });

  it('lists records newest first and keeps withdrawn ones as history (US4-1)', async () => {
    const address = email('history');
    const id = await create({ email: address, source: 'admin', consents: ['newsletter_marketing'] });
    const first = await detail(id);
    const unsubscribed = await h.app.inject({
      method: 'POST',
      url: `${SUBSCRIBERS}/${id}/unsubscribe`,
      cookies: ADMIN,
      payload: { expectedVersion: first.version },
    });
    expect(unsubscribed.statusCode, unsubscribed.body).toBe(200);
    const afterUnsubscribe = subscriberDetailSchema.parse(unsubscribed.json().data);
    expect(afterUnsubscribe.consents[0]!.withdrawnAt).toBe(afterUnsubscribe.unsubscribedAt);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await create({ email: address, source: 'admin', consents: ['newsletter_marketing'] });
    const read = await detail(id);
    expect(read.consents).toHaveLength(2);
    expect(read.consents[0]!.withdrawnAt).toBeNull();
    expect(read.consents[1]!.withdrawnAt).not.toBeNull();
    expect(Date.parse(read.consents[0]!.grantedAt)).toBeGreaterThan(Date.parse(read.consents[1]!.grantedAt));
  });

  it("keeps the channel and the language an operator names, and refuses ones the platform does not have (issue #3176)", async () => {
    const address = email('channel');
    const [channel] = (await h.em().getConnection().execute(`select id from sales_channels limit 1`)) as Array<{ id: string }>;
    const body = { email: address, source: 'admin', consents: ['newsletter_marketing'] };
    const post = (payload: Record<string, unknown>) => h.app.inject({ method: 'POST', url: SUBSCRIBERS, cookies: ADMIN, payload });
    for (const [payload, path] of [
      [{ ...body, salesChannelId: '31760000-0000-4000-8000-0000000000ff' }, 'salesChannelId'],
      [{ ...body, language: 'xx-XX' }, 'language'],
    ] as const) {
      const refused = await post(payload);
      expect(refused.statusCode, refused.body).toBe(422);
      expect(refused.body).toContain(`"path":"${path}"`);
    }
    const created = await post({ ...body, salesChannelId: channel!.id, language: 'pl-PL' });
    expect(created.statusCode, created.body).toBe(201);
    const [row] = (await h.em().getConnection().execute(`select id from newsletter_subscribers where email = ?`, [address])) as Array<{ id: string }>;
    expect(await detail(row!.id)).toMatchObject({ language: 'pl-PL', consents: [{ salesChannelId: channel!.id }] });
    const csv = await h.app.inject({ method: 'GET', url: `${SUBSCRIBERS}/export?q=${encodeURIComponent(address)}`, cookies: ADMIN });
    expect(csv.body.trim().split('\n')[1]).toMatch(/,pl-PL$/);
    expect(csv.body).toContain(channel!.id);
  });

  it('says a pre-feature consent was recorded without itemised text, inventing no record (US4-2)', async () => {
    const address = email('legacy');
    const [row] = (await h.em().getConnection().execute(
      `insert into newsletter_subscribers (id, email, status, consent_at, created_at, updated_at)
       values (gen_random_uuid(), ?, 'active', '2025-01-01T00:00:00Z', now(), now()) returning id`,
      [address],
    )) as Array<{ id: string }>;
    const read = await detail(row!.id);
    expect(read.consents).toEqual([]);
    expect(read.consentWithoutRecords).toBe(true);
    expect(read.consentAt).toBe('2025-01-01T00:00:00.000Z');
  });

  it('filters the list and the export by a missing consent (FR-024) and appends a text-free `consents` column (FR-022)', async () => {
    const holder = email('holder');
    const lacking = email('lacking');
    await create({ email: holder, source: 'admin', consents: ['newsletter_marketing'] });
    await create({ email: lacking });
    const q = `s196a-`;
    const listed = await h.app.inject({
      method: 'GET',
      url: `${SUBSCRIBERS}?q=${q}&missingConsent=newsletter_marketing&pageSize=200`,
      cookies: ADMIN,
    });
    expect(listed.statusCode, listed.body).toBe(200);
    const listedEmails = (listed.json().data.items as Array<{ email: string }>).map((item) => item.email);
    expect(listedEmails).toContain(lacking);
    expect(listedEmails).not.toContain(holder);
    expect(listed.json().data.total).toBe(listedEmails.length);

    const csv = await h.app.inject({
      method: 'GET',
      url: `${SUBSCRIBERS}/export?q=${q}&missingConsent=newsletter_marketing`,
      cookies: ADMIN,
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain(lacking);
    expect(csv.body).not.toContain(holder);

    const all = await h.app.inject({ method: 'GET', url: `${SUBSCRIBERS}/export?q=${encodeURIComponent(holder)}`, cookies: ADMIN });
    const [header, line] = all.body.trim().split('\n');
    expect(header!.split(',')).toEqual([...NEWSLETTER_SUBSCRIBER_CSV_COLUMNS]);
    // The JSON array, quoted by the CSV escaping; the language is the last cell.
    const cell = line!.slice(line!.lastIndexOf(',"[') + 2, line!.lastIndexOf('",')).replace(/""/g, '"');
    const entries = JSON.parse(cell) as unknown[];
    expect(entries).toHaveLength(1);
    expect(subscriberConsentCsvEntrySchema.parse(entries[0])).toMatchObject({ code: 'newsletter_marketing', withdrawnAt: null });
    expect(line).not.toContain('"text"');
  });
});
