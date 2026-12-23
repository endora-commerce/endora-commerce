import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { storefrontRobotsPolicyResponseSchema } from '@endora-commerce/contracts';
import { SalesChannel, Setting, SettingValue } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `GET /api/v1/storefront/seo/robots-policy`
 * (`specs/144-seo-search-engine-robots/contracts/crawler-policy.md` §1).
 *
 * The storefront's middleware asks this on behalf of every response it serves,
 * so the three things held here are the three it depends on: the body is the
 * contract schema and nothing more, no shared cache may keep it (the storefront
 * is the cache, and an intermediary holding the answer would stretch the time a
 * saved change takes to be in force without anybody seeing why), and it needs
 * no session.
 *
 * ## What is strict, and where
 *
 * The **consumer** tolerates members it does not know — the schema drops them —
 * so that a later backend can add a field without every storefront already
 * deployed reading the answer as unreadable. Strictness stays where it protects
 * something:
 *
 *  * `index` and `follow` must be present booleans (the schema; a storefront
 *    treats anything else as unreadable rather than guessing);
 *  * **this** backend sends exactly those two and `listings`
 *    (`specs/218-filter-landing-pages/contracts/seo-listing-robots.md` §2) and nothing else — held below,
 *    because "consumers tolerate extras" is not a licence to send any, and the
 *    stored token in particular is the module's own spelling;
 *  * a value outside the four choices is refused when it is **written**
 *    (`test/integration/seo/default-robots-write.test.ts`), and a stored value
 *    the mapping does not know is a `500`, not a `200` saying "no restriction"
 *    — the last case below. A storefront reads a `500` as "could not ask" and
 *    keeps what it knew; a permissive `200` would be definitive and would
 *    withdraw a `noindex` on the strength of a value nobody chose.
 */
describe('GET /api/v1/storefront/seo/robots-policy', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const URL = '/api/v1/storefront/seo/robots-policy';

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterEach(async () => {
    await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/admin/settings/seo.default_robots/values',
      cookies: admin,
    });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const store = async (value: string): Promise<void> => {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/seo.default_robots/value',
      cookies: admin,
      payload: { scope: 'all', value },
    });
    expect(res.statusCode, `storing ${value} must be accepted: ${res.body}`).toBe(200);
  };

  it('answers no restriction on an instance nobody configured', async () => {
    const res = await h.app.inject({ method: 'GET', url: URL });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: { index: true, follow: true, listings: { noindexFromFilterCount: 2 } } });
  });

  it.each([
    ['INDEX, FOLLOW', { index: true, follow: true }],
    ['NOINDEX, FOLLOW', { index: false, follow: true }],
    ['INDEX, NOFOLLOW', { index: true, follow: false }],
    ['NOINDEX, NOFOLLOW', { index: false, follow: false }],
  ])('answers the schema for a stored %s', async (stored, policy) => {
    await store(stored);
    const res = await h.app.inject({ method: 'GET', url: URL });
    expect(res.statusCode).toBe(200);
    const body = storefrontRobotsPolicyResponseSchema.parse(res.json());
    expect(body).toEqual({ data: { ...policy, listings: { noindexFromFilterCount: 2 } } });
    // The schema would drop an unknown member, so it cannot see one. The raw
    // body is what says this backend sends the two booleans, the rule for filtered listings and nothing else —
    // the stored spelling least of all.
    const raw = res.json() as { data: Record<string, unknown> };
    expect(Object.keys(raw)).toEqual(['data']);
    expect(Object.keys(raw.data).sort()).toEqual(['follow', 'index', 'listings']);
    expect(raw.data['listings']).toEqual({ noindexFromFilterCount: 2 });
    expect(res.body).not.toContain('INDEX');
  });

  it('forbids any cache from keeping the answer', async () => {
    const res = await h.app.inject({ method: 'GET', url: URL });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('needs no session, and answers the same with one', async () => {
    await store('NOINDEX, NOFOLLOW');
    const anonymous = await h.app.inject({ method: 'GET', url: URL });
    const signedIn = await h.app.inject({ method: 'GET', url: URL, cookies: admin });
    expect(anonymous.statusCode).toBe(200);
    expect(signedIn.statusCode).toBe(200);
    expect(anonymous.json()).toEqual(signedIn.json());
  });

  it('answers 500, not "no restriction", for a stored value outside the four choices', async () => {
    // Written around the settings API, which refuses such a value: straight
    // into the channel's own row, for a channel no other case here has read, so
    // no cached answer stands in front of it.
    const CHANNEL = 'pl_b2b_vip';
    const em = h.em();
    const setting = await em.findOneOrFail(Setting, { code: 'seo.default_robots' });
    const salesChannel = await em.findOneOrFail(SalesChannel, { code: CHANNEL });
    em.create(SettingValue, { setting, salesChannel, value: 'NOINDEX' });
    await em.flush();

    try {
      const res = await h.app.inject({
        method: 'GET',
        url: URL,
        headers: { 'x-sales-channel': CHANNEL },
      });
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain('"index"');
      // The neighbours are untouched: the failure is that channel's.
      const other = await h.app.inject({ method: 'GET', url: URL });
      expect(other.statusCode).toBe(200);
    } finally {
      // Through the API, so the settings cache is dropped with the row.
      const reset = await h.app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/settings/seo.default_robots/values?salesChannelCodes=${CHANNEL}`,
        cookies: admin,
      });
      expect(reset.statusCode, reset.body).toBe(200);
    }
  });
});
