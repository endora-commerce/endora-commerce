import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  newsletterConsentDefinitionListResponseSchema,
  newsletterConsentDefinitionSchema,
  publicNewsletterConsentsResponseSchema,
  type InlineRichText,
  type PublicNewsletterConsent,
} from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';

/**
 * `specs/196-newsletter-consents/` T019 — `GET /api/v1/newsletter/consents`
 * (`contracts/newsletter-consents.contract.md` §2): exactly the FR-004 members,
 * position order, the platform default language when the requested one has no
 * text, inactive definitions hidden, channel narrowing by `x-sales-channel`,
 * and `503 MODULE_DISABLED` while the newsletter is off.
 */

const URL = '/api/v1/newsletter/consents';
const ADMIN = { b2b_session: 'stub-admin-session' };
const DEFAULT_CHANNEL = { 'x-sales-channel': 'default' };

function text(words: string): InlineRichText {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }] };
}

describe('newsletter consents — public read (T019)', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const otherChannelCode = `s196-pub-${stamp}`.slice(0, 32);
  let defaultLanguage: string;
  const codes = {
    bound: `s196_pub_bound_${stamp}`,
    inactive: `s196_pub_inactive_${stamp}`,
    english: `s196_pub_english_${stamp}`,
  };

  async function read(headers: Record<string, string>, query = ''): Promise<PublicNewsletterConsent[]> {
    const res = await h.app.inject({ method: 'GET', url: `${URL}${query}`, headers });
    expect(res.statusCode, res.body).toBe(200);
    return publicNewsletterConsentsResponseSchema.parse(res.json().data).items;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const list = newsletterConsentDefinitionListResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: '/api/v1/admin/newsletter/consents', cookies: ADMIN })).json().data,
    );
    defaultLanguage = list.defaultLanguage;

    const em = h.em();
    const other = em.create(SalesChannel, {
      code: otherChannelCode,
      name: { en: 'S196 public' },
      defaultLanguage: 'en',
      defaultCurrency: 'EUR',
      languages: ['en'],
      currencies: ['EUR'],
      active: true,
      systemDefault: false,
      version: 1,
    });
    await em.persist(other).flush();

    const create = async (payload: Record<string, unknown>) => {
      const res = await h.app.inject({ method: 'POST', url: '/api/v1/admin/newsletter/consents', cookies: ADMIN, payload });
      expect(res.statusCode, res.body).toBe(201);
      return newsletterConsentDefinitionSchema.parse(res.json().data);
    };
    await create({ code: codes.bound, type: 'terms', texts: { [defaultLanguage]: text('bound') }, salesChannelIds: [other.id] });
    await create({ code: codes.inactive, type: 'terms', texts: { [defaultLanguage]: text('inactive') }, active: false });
    await create({ code: codes.english, type: 'privacy', texts: { [defaultLanguage]: text('default only') } });
  });

  afterAll(async () => {
    await h.em().execute(`delete from newsletter_consent_definitions where code in (?, ?, ?)`, [
      codes.bound,
      codes.inactive,
      codes.english,
    ]);
    await teardownBackendServer(h);
  });

  it('answers exactly the FR-004 members, in position order', async () => {
    const res = await h.app.inject({ method: 'GET', url: URL, headers: DEFAULT_CHANNEL });
    expect(res.statusCode).toBe(200);
    const items = (res.json() as { data: { items: Array<Record<string, unknown>> } }).data.items;
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(['code', 'language', 'position', 'required', 'text', 'type']);
    }
    const positions = items.map((item) => item['position'] as number);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(items.map((item) => item['code'])).toContain('newsletter_marketing');
  });

  it('answers the requested language where there is text, else the platform default, and says which', async () => {
    const items = await read(DEFAULT_CHANNEL, '?language=pl-PL');
    const seeded = items.find((item) => item.code === 'newsletter_marketing');
    expect(seeded?.language).toBe('pl-PL');
    const english = items.find((item) => item.code === codes.english);
    expect(english?.language).toBe(defaultLanguage);
  });

  it('hides an inactive definition', async () => {
    expect((await read(DEFAULT_CHANNEL)).map((item) => item.code)).not.toContain(codes.inactive);
  });

  it('narrows by the request channel: a bound definition shows on its channel only', async () => {
    expect((await read(DEFAULT_CHANNEL)).map((item) => item.code)).not.toContain(codes.bound);
    const onOther = (await read({ 'x-sales-channel': otherChannelCode })).map((item) => item.code);
    expect(onOther).toContain(codes.bound);
    expect(onOther).toContain('newsletter_marketing');
  });

  it('answers 503 MODULE_DISABLED while the newsletter is off', async () => {
    await withModuleOff('newsletter', 'deactivated', async () => {
      const res = await h.app.inject({ method: 'GET', url: URL, headers: DEFAULT_CHANNEL });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('MODULE_DISABLED');
    });
    expect((await h.app.inject({ method: 'GET', url: URL, headers: DEFAULT_CHANNEL })).statusCode).toBe(200);
  });
});
