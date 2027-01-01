import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { seedFeedPrices, setChannelStorefrontUrl } from '../../helpers/seed-product-feeds.js';
import {
  ADMIN,
  call,
  clearConfiguration,
  forgetTestRoles,
  roleWith,
  type TestRole,
} from '../product_visibility_rules/fixtures.js';

/**
 * `specs/202-product-visibility-rules/` T150 (FR-105, D28, FR-060, TM-22; US5-29 – US5-32) — the
 * feed's working link is never shown to a restricted administrator.
 *
 * The list, the detail, `PATCH` and the token revoke answer a restricted administrator (a role mapped
 * to a visibility category, or fail-closed) the masked form: the public URL built from the token's
 * prefix and `…`, `urlIsLive: false`, the plaintext nowhere in the body. Nothing is revoked: the
 * public URL keeps serving and the token columns are untouched. Unrestricted administrators, and
 * everyone while `product_visibility_rules` is off, get the working link.
 */

const FEEDS = '/api/v1/admin/product-feeds';
const MODULE = 'product_visibility_rules';
const FEED_PERMISSIONS = ['product_feeds:read', 'product_feeds:write'] as const;

interface Answer {
  status: number;
  raw: string;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- the envelope as the route answers it
}

interface TokenView {
  prefix: string | null;
  rotatedAt: string | null;
  revokedAt: string | null;
  url: string | null;
  urlIsLive: boolean;
}

describe('product feeds — the masked link for a restricted administrator (spec 202 T150)', () => {
  let h: BackendServerHandle;
  let templateId: string;
  let channelId: string;
  let categoryId: string;
  let domestic: TestRole;
  let failClosed: TestRole;

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);

  const send = async (method: 'GET' | 'POST' | 'PATCH', url: string, cookies: Record<string, string>, payload?: unknown): Promise<Answer> => {
    const res = await h.app.inject({ method, url, cookies, ...(payload !== undefined ? { payload: payload as never } : {}) });
    return { status: res.statusCode, raw: res.body, body: res.body ? JSON.parse(res.body) : null };
  };

  const map = async (role: TestRole, target: { kind: 'category'; categoryId: string } | { kind: 'unrestricted' } | null) => {
    const res = await call(h, 'PUT', `/role-mappings/${role.roleId}`, { payload: { target } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };

  interface Feed {
    id: string;
    /** The plaintext the platform administrator was handed at create. */
    token: string;
    prefix: string;
    liveUrl: string;
  }

  /** A feed created by the platform administrator, generated once so its link serves a file. */
  const publishedFeed = async (): Promise<Feed> => {
    const created = await send('POST', FEEDS, ADMIN, {
      name: 'PVR link feed',
      slug: `pvr-link-${randomUUID().slice(0, 8)}`,
      feedTemplateId: templateId,
      salesChannelId: channelId,
      languageCode: 'en-US',
      currencyCode: 'PLN',
      pricePresentation: 'net',
    });
    expect(created.status, created.raw).toBe(201);
    const id = created.body.data.feed.id as string;
    const run = await h.productFeeds.generation.generateNow(id, { trigger: 'manual' });
    expect(['completed', 'completed_with_warnings']).toContain(run.status);
    return {
      id,
      token: created.body.data.issuedToken.token as string,
      prefix: created.body.data.issuedToken.prefix as string,
      liveUrl: created.body.data.issuedToken.url as string,
    };
  };

  const maskedUrlOf = (feed: Feed) => feed.liveUrl.replace(feed.token, `${feed.prefix}…`);

  const tokenColumns = async (feedId: string) =>
    (await sql<Record<string, unknown>>(
      `select "token_hash", "token_prefix", "token_revoked_at" from "product_feeds" where "id" = ?`,
      [feedId],
    ))[0]!;

  const publicFetch = (token: string) => h.app.inject({ method: 'GET', url: `/api/v1/public/product-feeds/${token}` });

  const expectMasked = (view: TokenView, feed: Feed, label: string) => {
    expect(view.url, label).toBe(maskedUrlOf(feed));
    expect(view.urlIsLive, label).toBe(false);
    expect(view.prefix, label).toBe(feed.prefix);
    expect(view.revokedAt, label).toBeNull();
  };

  const expectLive = (view: TokenView, feed: Feed, label: string) => {
    expect(view.url, label).toBe(feed.liveUrl);
    expect(view.urlIsLive, label).toBe(true);
    expect(view.prefix, label).toBe(feed.prefix);
  };

  /** The list row, the detail and the `PATCH` answer, as one administrator reads one feed. */
  const threeReads = async (cookies: Record<string, string>, feed: Feed) => {
    const list = await send('GET', `${FEEDS}?limit=200`, cookies);
    const detail = await send('GET', `${FEEDS}/${feed.id}`, cookies);
    const patch = await send('PATCH', `${FEEDS}/${feed.id}`, cookies, { name: `Renamed ${randomUUID().slice(0, 6)}` });
    for (const [what, res] of [
      ['list', list],
      ['detail', detail],
      ['patch', patch],
    ] as const) {
      expect(res.status, `${what}: ${res.raw}`).toBe(200);
    }
    const row = (list.body.data as Array<{ id: string; token: TokenView }>).find((r) => r.id === feed.id);
    expect(row, 'the feed is on the list').toBeDefined();
    return {
      raws: [list.raw, detail.raw, patch.raw],
      views: { list: row!.token, detail: detail.body.data.token as TokenView, patch: patch.body.data.token as TokenView },
    };
  };

  const restricted = () =>
    [
      ['a role mapped to a category', domestic],
      ['a fail-closed role', failClosed],
    ] as const;

  beforeAll(async () => {
    // A recoverable token needs the encryption key: without it every link is masked anyway.
    process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] =
      process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] ?? randomBytes(32).toString('base64');
    h = await setupBackendServer();
    await clearConfiguration(h);
    await seedFeedPrices(h.em(), { code: `pvr_link_${randomUUID().slice(0, 8)}` });
    await setChannelStorefrontUrl(h, 'pl_retail');

    const templates = await send('GET', '/api/v1/admin/feed-templates', ADMIN);
    expect(templates.status, templates.raw).toBe(200);
    templateId = (templates.body.data as Array<{ id: string; systemCode: string | null }>).find(
      (t) => t.systemCode === 'google_merchant_v1',
    )!.id;
    channelId = (await h.em().findOneOrFail(SalesChannel, { code: 'pl_retail' })).id;

    const category = await call(h, 'POST', '/categories', {
      payload: { name: `Feeds 3g ${randomUUID().slice(0, 8)}`, conditions: [{ currencyCode: 'EUR', threshold: 'gt_zero' }] },
    });
    expect(category.status, JSON.stringify(category.body)).toBe(201);
    categoryId = category.body.data.id;

    domestic = await roleWith(h, FEED_PERMISSIONS, 'pvr_link_dom');
    await map(domestic, { kind: 'category', categoryId });
    // Unmapped and holding `rfqs:handle`: fail-closed (FR-023).
    failClosed = await roleWith(h, [...FEED_PERMISSIONS, 'rfqs:handle'], 'pvr_link_fc');
  }, 5 * 60_000);

  afterAll(async () => {
    if (h) {
      await clearConfiguration(h);
      forgetTestRoles();
      await teardownBackendServer(h);
    }
  });

  it('the platform administrator gets the working link (fixture check)', async () => {
    const feed = await publishedFeed();
    expect(feed.liveUrl).toContain(feed.token);
    const { views } = await threeReads(ADMIN, feed);
    for (const [what, view] of Object.entries(views)) expectLive(view, feed, what);
  });

  describe('US5-29, US5-30 — masked for a restricted administrator', () => {
    it.each([
      ['a role mapped to a category', () => domestic],
      ['a fail-closed role', () => failClosed],
    ])('%s: list, detail and PATCH answer the masked link; the plaintext is in no body', async (who, role) => {
      const feed = await publishedFeed();
      const { raws, views } = await threeReads(role().cookies, feed);
      for (const [what, view] of Object.entries(views)) expectMasked(view, feed, `${who} ${what}`);
      for (const raw of raws) {
        expect(raw, who).not.toContain(feed.token);
        expect(raw, who).not.toContain(feed.liveUrl);
      }
    });

    it.each([
      ['a role mapped to a category', () => domestic],
      ['a fail-closed role', () => failClosed],
    ])('%s: token revoke answers url null and the link stops serving (pin)', async (who, role) => {
      const feed = await publishedFeed();
      const res = await send('POST', `${FEEDS}/${feed.id}/token/revoke`, role().cookies);
      expect(res.status, res.raw).toBe(200);
      const view = res.body.data.token as TokenView;
      expect(view.url, who).toBeNull();
      expect(view.urlIsLive, who).toBe(false);
      expect(view.revokedAt, who).toEqual(expect.any(String));
      expect(res.raw, who).not.toContain(feed.token);
      expect((await publicFetch(feed.token)).statusCode, who).toBe(404);
    });
  });

  describe('US5-31 — the working link for unrestricted administrators (pins)', () => {
    it('a role holding a self-lifting permission', async () => {
      const role = await roleWith(h, [...FEED_PERMISSIONS, 'rfqs:handle', 'admin_users:manage'], 'pvr_link_lift');
      const feed = await publishedFeed();
      const { views } = await threeReads(role.cookies, feed);
      for (const [what, view] of Object.entries(views)) expectLive(view, feed, `self-lifting ${what}`);
    });

    it('a role mapped to unrestricted', async () => {
      const role = await roleWith(h, [...FEED_PERMISSIONS, 'rfqs:handle'], 'pvr_link_unr');
      await map(role, { kind: 'unrestricted' });
      const feed = await publishedFeed();
      const { views } = await threeReads(role.cookies, feed);
      for (const [what, view] of Object.entries(views)) expectLive(view, feed, `mapped to unrestricted ${what}`);
    });

    it('an unmapped role that is not fail-closed', async () => {
      const role = await roleWith(h, FEED_PERMISSIONS, 'pvr_link_plain');
      const feed = await publishedFeed();
      const { views } = await threeReads(role.cookies, feed);
      for (const [what, view] of Object.entries(views)) expectLive(view, feed, `unmapped ${what}`);
    });

    it.each(['deactivated', 'platform-unavailable'] as const)('%s: the restricted roles get the working link', async (axis) => {
      const feeds: Array<[string, TestRole, Feed]> = [];
      for (const [who, role] of restricted()) feeds.push([who, role, await publishedFeed()]);
      await withModuleOff(MODULE, axis, async () => {
        for (const [who, role, feed] of feeds) {
          const { views } = await threeReads(role.cookies, feed);
          for (const [what, view] of Object.entries(views)) expectLive(view, feed, `${axis} — ${who} ${what}`);
        }
      });
    });
  });

  it('US5-32 — after the restricted reads the link still serves, and the token columns are unchanged (pin)', async () => {
    const feed = await publishedFeed();
    const before = await tokenColumns(feed.id);
    for (const [, role] of restricted()) await threeReads(role.cookies, feed);
    expect(await tokenColumns(feed.id)).toEqual(before);
    const served = await publicFetch(feed.token);
    expect(served.statusCode, served.body.slice(0, 300)).toBe(200);
    expect(served.rawPayload.length).toBeGreaterThan(0);
  });

  it('FR-060 — mapping the role between two detail reads: live, then masked', async () => {
    const role = await roleWith(h, FEED_PERMISSIONS, 'pvr_link_next');
    const feed = await publishedFeed();
    const first = await send('GET', `${FEEDS}/${feed.id}`, role.cookies);
    expect(first.status, first.raw).toBe(200);
    expectLive(first.body.data.token as TokenView, feed, 'before the mapping');
    await map(role, { kind: 'category', categoryId });
    try {
      const second = await send('GET', `${FEEDS}/${feed.id}`, role.cookies);
      expect(second.status, second.raw).toBe(200);
      expectMasked(second.body.data.token as TokenView, feed, 'after the mapping');
      expect(second.raw).not.toContain(feed.token);
    } finally {
      await map(role, null);
    }
  });
});
