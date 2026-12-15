import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FeedDeliveryProtocol } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { seedFeedPrices, setChannelStorefrontUrl } from '../../helpers/seed-product-feeds.js';
import type {
  FeedDeliveryAdapter,
  FeedDeliverySendInput,
  FeedDeliveryTarget,
} from '../../../../packages/modules/product_feeds/src/backend/services/delivery/delivery-adapter.interface.js';
import {
  ADMIN,
  call,
  clearConfiguration,
  forgetTestRoles,
  roleWith,
  type TestRole,
} from '../product_visibility_rules/fixtures.js';

/**
 * `specs/202-product-visibility-rules/` T141 (FR-087, FR-060, FR-073, TM-22; US5-19 – US5-28) — the
 * five product feed refusals against the database.
 *
 * A restricted administrator (a role mapped to a visibility category, or fail-closed) holding
 * `product_feeds:write` cannot create or duplicate a feed, rotate its token, download its files or
 * save its delivery settings: nothing is written or audited, the token and the delivery target stay
 * as they were, and no file byte is returned, whoever created the feed. The sentence is FR-087's,
 * in the administrator's stored language, and names no category. The delivery connection test is
 * not refused. Unrestricted administrators, and everyone while `product_visibility_rules` is off,
 * get today's answers. What existed before the role was mapped keeps working (D7 pattern): the
 * feed's public URL, its runs and its delivery target.
 *
 * T174 (D32, FR-110, SC-003; US5-42 – US5-46) — the same roles cannot generate a feed or save an
 * edit that changes a selection field: no run row, nothing of the feed written, no audit entry. A
 * rename, a schedule or enabled change and a body re-sending the stored values are saved. A feed
 * that does not exist answers `404` as today. Unrestricted roles and the module off are today's.
 *
 * T191 (D32, maintainer ruling 2026-12-15) — the interleaving: another administrator's edit commits
 * after the pre-handler read the feed and before the write; the restricted role re-sending the old
 * value is refused by the re-check inside the write, and the row keeps the other edit.
 */

const FEEDS = '/api/v1/admin/product-feeds';
const MODULE = 'product_visibility_rules';
const REASON = 'product_visibility_restricted';
const FEED_PERMISSIONS = ['product_feeds:read', 'product_feeds:write'] as const;

type Code =
  | 'product_visibility_restricted_product_feed_create'
  | 'product_visibility_restricted_product_feed_duplicate'
  | 'product_visibility_restricted_product_feed_token_rotate'
  | 'product_visibility_restricted_product_feed_download'
  | 'product_visibility_restricted_product_feed_delivery_update'
  | 'product_visibility_restricted_product_feed_generate'
  | 'product_visibility_restricted_product_feed_selection_update';

/** FR-087's five pairs and FR-110's two (D32), verbatim. */
const SENTENCE: Record<Code, { en: string; pl: string }> = {
  product_visibility_restricted_product_feed_create: {
    en: 'Your role has limited product visibility, so it cannot create product feeds. Ask an administrator with full product visibility.',
    pl: 'Twoja rola ma ograniczoną widoczność produktów, więc nie może tworzyć feedów produktowych. Poproś administratora z pełną widocznością produktów.',
  },
  product_visibility_restricted_product_feed_token_rotate: {
    en: "Your role has limited product visibility, so it cannot replace a product feed's link. Ask an administrator with full product visibility.",
    pl: 'Twoja rola ma ograniczoną widoczność produktów, więc nie może zastąpić linku feedu produktowego. Poproś administratora z pełną widocznością produktów.',
  },
  product_visibility_restricted_product_feed_download: {
    en: 'Your role has limited product visibility, so it cannot download product feed files. Ask an administrator with full product visibility.',
    pl: 'Twoja rola ma ograniczoną widoczność produktów, więc nie może pobierać plików feedów produktowych. Poproś administratora z pełną widocznością produktów.',
  },
  product_visibility_restricted_product_feed_duplicate: {
    en: 'Your role has limited product visibility, so it cannot duplicate product feeds. Ask an administrator with full product visibility.',
    pl: 'Twoja rola ma ograniczoną widoczność produktów, więc nie może duplikować feedów produktowych. Poproś administratora z pełną widocznością produktów.',
  },
  product_visibility_restricted_product_feed_delivery_update: {
    en: "Your role has limited product visibility, so it cannot save a product feed's delivery settings. Ask an administrator with full product visibility.",
    pl: 'Twoja rola ma ograniczoną widoczność produktów, więc nie może zapisywać ustawień dostarczania feedu produktowego. Poproś administratora z pełną widocznością produktów.',
  },
  product_visibility_restricted_product_feed_generate: {
    en: 'Your role has limited product visibility, so it cannot generate product feeds. Ask an administrator with full product visibility.',
    pl: 'Twoja rola ma ograniczoną widoczność produktów, więc nie może generować feedów produktowych. Poproś administratora z pełną widocznością produktów.',
  },
  product_visibility_restricted_product_feed_selection_update: {
    en: 'Your role has limited product visibility, so it cannot change which products or prices a product feed holds. Ask an administrator with full product visibility.',
    pl: 'Twoja rola ma ograniczoną widoczność produktów, więc nie może zmieniać produktów ani cen, które zawiera feed produktowy. Poproś administratora z pełną widocznością produktów.',
  },
};

interface Answer {
  status: number;
  raw: string;
  rawPayload: Buffer;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- the envelope as the route answers it
  headers: Record<string, unknown>;
}

/** Records what the delivery worker and the connection test hand the transport; opens no socket. */
class RecordingAdapter implements FeedDeliveryAdapter {
  readonly sends: Array<{ filename: string; bytes: number; target: FeedDeliveryTarget }> = [];
  readonly checks: FeedDeliveryTarget[] = [];

  constructor(readonly protocol: FeedDeliveryProtocol) {}

  async send(input: FeedDeliverySendInput): Promise<void> {
    let bytes = 0;
    for await (const chunk of input.body) bytes += (chunk as Buffer).length;
    this.sends.push({ filename: input.filename, bytes, target: input.target });
  }

  async check(target: FeedDeliveryTarget): Promise<void> {
    this.checks.push(target);
  }
}

/** A host the outbound destination check lets through (`delivery-config.test.ts`). */
const sftpTarget = (directoryPath = '/incoming/feeds') => ({
  enabled: true,
  protocol: 'sftp',
  host: 'sftp.partner.example',
  username: 'acme',
  password: 'pvr-feed-secret',
  directoryPath,
});

describe('product feeds — refused for a restricted administrator (spec 202 T141)', () => {
  let h: BackendServerHandle;
  let templateId: string;
  let channelId: string;
  let categoryId: string;
  let categoryName: string;
  let domestic: TestRole;
  let failClosed: TestRole;
  const sftp = new RecordingAdapter('sftp');

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);

  const send = async (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
    url: string,
    cookies: Record<string, string>,
    payload?: unknown,
  ): Promise<Answer> => {
    const res = await h.app.inject({ method, url, cookies, ...(payload !== undefined ? { payload: payload as never } : {}) });
    const json = String(res.headers['content-type'] ?? '').includes('application/json');
    return {
      status: res.statusCode,
      raw: res.body,
      rawPayload: res.rawPayload,
      body: json && res.body ? JSON.parse(res.body) : null,
      headers: res.headers,
    };
  };

  /** An administrator's answers are in their stored language (D-132), not the browser's. */
  const speaking = async <T>(role: TestRole, language: 'en' | 'pl', work: () => Promise<T>): Promise<T> => {
    await sql(`update "admin_users" set "preferred_language" = ? where "id" = ?`, [language, role.adminUserId]);
    try {
      return await work();
    } finally {
      await sql(`update "admin_users" set "preferred_language" = null where "id" = ?`, [role.adminUserId]);
    }
  };

  const map = async (role: TestRole, target: { kind: 'category'; categoryId: string } | { kind: 'unrestricted' } | null) => {
    const res = await call(h, 'PUT', `/role-mappings/${role.roleId}`, { payload: { target } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };

  const feedBody = (over: Record<string, unknown> = {}) => ({
    name: 'PVR refusal feed',
    slug: `pvr-feed-${randomUUID().slice(0, 8)}`,
    feedTemplateId: templateId,
    salesChannelId: channelId,
    languageCode: 'en-US',
    currencyCode: 'PLN',
    pricePresentation: 'net',
    ...over,
  });

  interface Feed {
    id: string;
    token: string;
    runId: string;
  }

  /** A feed created by `cookies`, generated once, so it has a published file and a run's file. */
  const publishedFeed = async (cookies: Record<string, string> = ADMIN): Promise<Feed> => {
    const created = await send('POST', FEEDS, cookies, feedBody());
    expect(created.status, created.raw).toBe(201);
    const id = created.body.data.feed.id as string;
    const run = await h.productFeeds.generation.generateNow(id, { trigger: 'manual' });
    expect(['completed', 'completed_with_warnings']).toContain(run.status);
    return { id, token: created.body.data.issuedToken.token as string, runId: run.id };
  };

  const feedCount = async () => (await sql<{ n: number }>(`select count(*)::int as n from "product_feeds"`))[0]!.n;
  const auditCount = async (role: TestRole) =>
    (await sql<{ n: number }>(`select count(*)::int as n from "audit_log_entries" where "actor_admin_user_id" = ?`, [role.adminUserId]))[0]!.n;
  const tokenOf = async (feedId: string) =>
    (await sql<{ token_hash: string | null; token_prefix: string | null }>(
      `select "token_hash", "token_prefix" from "product_feeds" where "id" = ?`,
      [feedId],
    ))[0]!;
  const deliveryOf = async (feedId: string) => {
    const [row] = await sql<{ row: Record<string, unknown> }>(
      `select row_to_json(d) as "row" from "product_feed_deliveries" d where d."product_feed_id" = ?`,
      [feedId],
    );
    if (!row) return null;
    const code = row.row['credential_code'] as string;
    const [credentials] = await sql<{ row: Record<string, unknown> }>(
      `select row_to_json(c) as "row" from "credential_configurations" c where c."code" = ?`,
      [code],
    );
    return { delivery: row.row, credentials: credentials?.row ?? null };
  };
  const publicFetch = (token: string) => h.app.inject({ method: 'GET', url: `/api/v1/public/product-feeds/${token}` });

  const expectRefused = (res: Answer, code: Code, language: 'en' | 'pl' = 'en') => {
    expect(res.status, res.raw).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(res.body.error.details).toEqual({ reason: REASON, code });
    expect(res.body.error.message).toBe(SENTENCE[code][language]);
    expect(res.headers['content-disposition']).toBeUndefined();
    expect(res.raw).not.toContain('issuedToken');
    expect(res.raw).not.toContain(categoryName);
    expect(res.raw).not.toContain(categoryId);
  };

  /** The six routes, as one administrator calls them on one feed. */
  const sixRoutes = async (cookies: Record<string, string>, feed: Feed, deliveryFeedId: string) => ({
    create: await send('POST', FEEDS, cookies, feedBody()),
    duplicate: await send('POST', `${FEEDS}/${feed.id}/duplicate`, cookies, {
      name: 'Duplicated feed',
      slug: `pvr-dup-${randomUUID().slice(0, 8)}`,
    }),
    rotate: await send('POST', `${FEEDS}/${feed.id}/token/rotate`, cookies),
    runDownload: await send('GET', `${FEEDS}/${feed.id}/runs/${feed.runId}/artefact`, cookies),
    publishedDownload: await send('GET', `${FEEDS}/${feed.id}/artefact`, cookies),
    deliveryUpdate: await send('PUT', `${FEEDS}/${deliveryFeedId}/delivery`, cookies, sftpTarget()),
  });

  /** Today's answers: created, rotated, file bytes, saved. */
  const expectToday = (answers: Awaited<ReturnType<typeof sixRoutes>>, who: string) => {
    expect(answers.create.status, `${who} create: ${answers.create.raw}`).toBe(201);
    expect(answers.duplicate.status, `${who} duplicate: ${answers.duplicate.raw}`).toBe(201);
    expect(answers.rotate.status, `${who} rotate: ${answers.rotate.raw}`).toBe(200);
    expect(answers.rotate.body.data.token, who).toEqual(expect.any(String));
    for (const download of [answers.runDownload, answers.publishedDownload]) {
      expect(download.status, `${who} download: ${download.raw.slice(0, 300)}`).toBe(200);
      expect(download.headers['content-disposition'], who).toMatch(/^attachment;/);
      expect(download.rawPayload.length, who).toBeGreaterThan(0);
    }
    expect(answers.deliveryUpdate.status, `${who} delivery: ${answers.deliveryUpdate.raw}`).toBe(200);
  };

  const restricted = () =>
    [
      ['a role mapped to a category', domestic],
      ['a fail-closed role', failClosed],
    ] as const;

  beforeAll(async () => {
    process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] =
      process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] ?? randomBytes(32).toString('base64');
    h = await setupBackendServer({
      feedDeliveryAdapters: new Map<FeedDeliveryProtocol, FeedDeliveryAdapter>([['sftp', sftp]]),
    });
    await clearConfiguration(h);
    await seedFeedPrices(h.em(), { code: `pvr_feed_${randomUUID().slice(0, 8)}` });
    await setChannelStorefrontUrl(h, 'pl_retail');

    const templates = await send('GET', '/api/v1/admin/feed-templates', ADMIN);
    expect(templates.status, templates.raw).toBe(200);
    templateId = (templates.body.data as Array<{ id: string; systemCode: string | null }>).find(
      (t) => t.systemCode === 'google_merchant_v1',
    )!.id;
    channelId = (await h.em().findOneOrFail(SalesChannel, { code: 'pl_retail' })).id;

    categoryName = `Feeds 3f ${randomUUID().slice(0, 8)}`;
    const category = await call(h, 'POST', '/categories', {
      payload: { name: categoryName, conditions: [{ currencyCode: 'EUR', threshold: 'gt_zero' }] },
    });
    expect(category.status, JSON.stringify(category.body)).toBe(201);
    categoryId = category.body.data.id;

    domestic = await roleWith(h, FEED_PERMISSIONS, 'pvr_feed_dom');
    await map(domestic, { kind: 'category', categoryId });
    // Unmapped and holding `rfqs:handle`: fail-closed (FR-023).
    failClosed = await roleWith(h, [...FEED_PERMISSIONS, 'rfqs:handle'], 'pvr_feed_fc');
  }, 5 * 60_000);

  afterAll(async () => {
    if (h) {
      await clearConfiguration(h);
      forgetTestRoles();
      await teardownBackendServer(h);
    }
  });

  describe('refused (US5-19 – US5-21, US5-24, US5-25)', () => {
    it.each([
      ['a role mapped to a category', () => domestic],
      ['a fail-closed role', () => failClosed],
    ])('%s: create and duplicate write no feed and no audit entry (US5-19, US5-24)', async (_who, role) => {
      const feed = await publishedFeed();
      const feeds = await feedCount();
      const audits = await auditCount(role());
      expectRefused(await send('POST', FEEDS, role().cookies, feedBody()), 'product_visibility_restricted_product_feed_create');
      expectRefused(
        await send('POST', `${FEEDS}/${feed.id}/duplicate`, role().cookies, { name: 'Copy', slug: `pvr-dup-${randomUUID().slice(0, 8)}` }),
        'product_visibility_restricted_product_feed_duplicate',
      );
      expect(await feedCount()).toBe(feeds);
      expect(await auditCount(role())).toBe(audits);
    });

    it.each([
      ['a role mapped to a category', () => domestic],
      ['a fail-closed role', () => failClosed],
    ])('%s: rotate keeps the token, and the public URL still serves the file (US5-20)', async (_who, role) => {
      const feed = await publishedFeed();
      const before = await tokenOf(feed.id);
      const audits = await auditCount(role());
      const res = await send('POST', `${FEEDS}/${feed.id}/token/rotate`, role().cookies);
      expectRefused(res, 'product_visibility_restricted_product_feed_token_rotate');
      expect(res.raw).not.toContain('"token"');
      expect(res.raw).not.toContain('"url"');
      expect(await tokenOf(feed.id)).toEqual(before);
      expect(await auditCount(role())).toBe(audits);
      const served = await publicFetch(feed.token);
      expect(served.statusCode, served.body.slice(0, 300)).toBe(200);
      expect(served.rawPayload.length).toBeGreaterThan(0);
    });

    it('both downloads return no file byte, whoever created the feed (US5-21)', async () => {
      const byAdmin = await publishedFeed();
      // Each role's own feed, created while the role was not restricted.
      await map(domestic, null);
      const byDomestic = await publishedFeed(domestic.cookies);
      await map(domestic, { kind: 'category', categoryId });
      await map(failClosed, { kind: 'unrestricted' });
      const byFailClosed = await publishedFeed(failClosed.cookies);
      await map(failClosed, null);

      for (const [who, role] of restricted()) {
        const own = role === domestic ? byDomestic : byFailClosed;
        for (const feed of [byAdmin, own]) {
          for (const url of [`${FEEDS}/${feed.id}/runs/${feed.runId}/artefact`, `${FEEDS}/${feed.id}/artefact`]) {
            const res = await send('GET', url, role.cookies);
            expectRefused(res, 'product_visibility_restricted_product_feed_download');
            expect(String(res.headers['content-type']), `${who} ${url}`).toContain('application/json');
            expect(res.raw, `${who} ${url}`).not.toContain('<rss');
          }
        }
      }
    });

    it('delivery update leaves the stored target, its credentials and an absent target as they were (US5-25)', async () => {
      for (const [, role] of restricted()) {
        const withTarget = await publishedFeed();
        const put = await send('PUT', `${FEEDS}/${withTarget.id}/delivery`, ADMIN, sftpTarget());
        expect(put.status, put.raw).toBe(200);
        const without = await publishedFeed();
        const storedBefore = await deliveryOf(withTarget.id);
        expect(storedBefore).not.toBeNull();
        const audits = await auditCount(role);

        expectRefused(
          await send('PUT', `${FEEDS}/${withTarget.id}/delivery`, role.cookies, sftpTarget('/incoming/elsewhere')),
          'product_visibility_restricted_product_feed_delivery_update',
        );
        expectRefused(
          await send('PUT', `${FEEDS}/${without.id}/delivery`, role.cookies, sftpTarget()),
          'product_visibility_restricted_product_feed_delivery_update',
        );
        expect(await deliveryOf(withTarget.id)).toEqual(storedBefore);
        expect(await deliveryOf(without.id)).toBeNull();
        expect(await auditCount(role)).toBe(audits);

        // …and the next run delivers where it did before.
        const sendsBefore = sftp.sends.length;
        const run = await h.productFeeds.generation.generateNow(withTarget.id, { trigger: 'manual' });
        expect(['completed', 'completed_with_warnings']).toContain(run.status);
        const sent = sftp.sends.slice(sendsBefore);
        expect(sent).toHaveLength(1);
        expect(sent[0]!.target.directoryPath).toBe('/incoming/feeds');
      }
    });

    it('answers in the administrator’s stored language with FR-087’s sentences, naming no category', async () => {
      const feed = await publishedFeed();
      const deliveryFeed = await publishedFeed();
      for (const [, role] of restricted()) {
        for (const language of ['pl', 'en'] as const) {
          const answers = await speaking(role, language, () => sixRoutes(role.cookies, feed, deliveryFeed.id));
          expectRefused(answers.create, 'product_visibility_restricted_product_feed_create', language);
          expectRefused(answers.duplicate, 'product_visibility_restricted_product_feed_duplicate', language);
          expectRefused(answers.rotate, 'product_visibility_restricted_product_feed_token_rotate', language);
          expectRefused(answers.runDownload, 'product_visibility_restricted_product_feed_download', language);
          expectRefused(answers.publishedDownload, 'product_visibility_restricted_product_feed_download', language);
          expectRefused(answers.deliveryUpdate, 'product_visibility_restricted_product_feed_delivery_update', language);
        }
      }
    });

    it('applies from the next request after the role is mapped (FR-060)', async () => {
      const role = await roleWith(h, FEED_PERMISSIONS, 'pvr_feed_next');
      expect((await send('POST', FEEDS, role.cookies, feedBody())).status).toBe(201);
      await map(role, { kind: 'category', categoryId });
      expectRefused(await send('POST', FEEDS, role.cookies, feedBody()), 'product_visibility_restricted_product_feed_create');
      await map(role, null);
    });
  });

  describe('the delivery connection test is not refused (US5-26, regression pin)', () => {
    it('answers the restricted roles as the platform administrator, and delivers no file', async () => {
      const answers: Array<[string, Answer]> = [];
      const sendsBefore = sftp.sends.length;
      const checksBefore = sftp.checks.length;
      // One feed per caller: the test is rate-limited per feed.
      for (const [who, cookies] of [
        ['the platform administrator', ADMIN],
        ['a role mapped to a category', domestic.cookies],
        ['a fail-closed role', failClosed.cookies],
      ] as const) {
        const feed = await publishedFeed();
        const put = await send('PUT', `${FEEDS}/${feed.id}/delivery`, ADMIN, sftpTarget());
        expect(put.status, put.raw).toBe(200);
        const delivered = (await sql<{ n: number }>(
          `select count(*)::int as n from "product_feed_delivery_attempts" where "product_feed_id" = ? and "is_test" = false`,
          [feed.id],
        ))[0]!.n;
        answers.push([who, await send('POST', `${FEEDS}/${feed.id}/delivery/test`, cookies, {})]);
        const deliveredAfter = (await sql<{ n: number }>(
          `select count(*)::int as n from "product_feed_delivery_attempts" where "product_feed_id" = ? and "is_test" = false`,
          [feed.id],
        ))[0]!.n;
        expect(deliveredAfter, who).toBe(delivered);
      }
      const [, admin] = answers[0]!;
      expect(admin.status, admin.raw).toBe(200);
      for (const [who, res] of answers) {
        expect(res.status, `${who}: ${res.raw}`).toBe(admin.status);
        expect(res.body.error?.details?.reason, who).toBeUndefined();
        expect(Object.keys(res.body.data).sort(), who).toEqual(Object.keys(admin.body.data).sort());
        expect(res.body.data.ok, who).toBe(admin.body.data.ok);
      }
      expect(sftp.sends.length).toBe(sendsBefore);
      // The connection was checked once per caller, the restricted roles included.
      expect(sftp.checks.length).toBe(checksBefore + answers.length);
    });
  });

  describe('unrestricted administrators get today’s answers (US5-22, US5-27, regression pins)', () => {
    const today = async (who: string, cookies: Record<string, string>) => {
      const feed = await publishedFeed();
      const deliveryFeed = await publishedFeed();
      expectToday(await sixRoutes(cookies, feed, deliveryFeed.id), who);
    };

    it('the platform administrator', async () => {
      await today('the platform administrator', ADMIN);
    });

    it('a role holding a self-lifting permission', async () => {
      const role = await roleWith(h, [...FEED_PERMISSIONS, 'rfqs:handle', 'admin_users:manage'], 'pvr_feed_lift');
      await today('self-lifting', role.cookies);
    });

    it('a role mapped to unrestricted', async () => {
      const role = await roleWith(h, [...FEED_PERMISSIONS, 'rfqs:handle'], 'pvr_feed_unr');
      await map(role, { kind: 'unrestricted' });
      await today('mapped to unrestricted', role.cookies);
    });

    it('an unmapped role that is not fail-closed', async () => {
      const role = await roleWith(h, FEED_PERMISSIONS, 'pvr_feed_plain');
      await today('unmapped', role.cookies);
    });
  });

  describe('module off (US5-22, US5-28, regression pins)', () => {
    it.each(['deactivated', 'platform-unavailable'] as const)('%s: the restricted roles get today’s answers on all six routes', async (axis) => {
      const feeds: Array<[string, TestRole, Feed, Feed]> = [];
      for (const [who, role] of restricted()) feeds.push([who, role, await publishedFeed(), await publishedFeed()]);
      await withModuleOff(MODULE, axis, async () => {
        for (const [who, role, feed, deliveryFeed] of feeds) {
          expectToday(await sixRoutes(role.cookies, feed, deliveryFeed.id), `${axis} — ${who}`);
        }
      });
    });
  });

  describe('generate and a selection-changing edit are refused (T174, D32, FR-110)', () => {
    const runCount = async (feedId: string) =>
      (await sql<{ n: number }>(`select count(*)::int as n from "product_feed_runs" where "product_feed_id" = ?`, [feedId]))[0]!.n;
    const feedRow = async (feedId: string) =>
      (await sql<{ row: Record<string, unknown> }>(`select row_to_json(f) as "row" from "product_feeds" f where f."id" = ?`, [feedId]))[0]!.row;
    const changes = (): Array<[string, Record<string, unknown>]> => [
      ['selectionRule', { selectionRule: { kind: 'condition', field: { kind: 'builtin', key: 'brand' }, op: 'eq', values: ['x'] } }],
      ['salesChannelId', { salesChannelId: randomUUID() }],
      ['priceListId', { priceListId: randomUUID() }],
      ['currencyCode', { currencyCode: 'EUR' }],
      ['pricePresentation', { pricePresentation: 'gross', taxCountry: 'PL' }],
      ['taxCountry', { taxCountry: 'DE' }],
      ['languageCode', { languageCode: 'pl' }],
      ['feedTemplateId', { feedTemplateId: randomUUID() }],
      ['with allowed fields beside it', { name: 'Renamed', schedule: null, enabled: false, selectionRule: { kind: 'condition', field: { kind: 'builtin', key: 'brand' }, op: 'eq', values: ['y'] } }],
    ];

    it.each([
      ['a role mapped to a category', () => domestic],
      ['a fail-closed role', () => failClosed],
    ])('%s: generate creates and queues no run, for an existing, a disabled and an unknown feed (US5-42)', async (_who, role) => {
      const feed = await publishedFeed();
      const disabled = await publishedFeed();
      expect((await send('PATCH', `${FEEDS}/${disabled.id}`, ADMIN, { enabled: false })).status).toBe(200);
      const runs = await runCount(feed.id);
      const audits = await auditCount(role());
      for (const id of [feed.id, disabled.id, randomUUID()]) {
        expectRefused(await send('POST', `${FEEDS}/${id}/generate`, role().cookies), 'product_visibility_restricted_product_feed_generate');
      }
      expect(await runCount(feed.id)).toBe(runs);
      expect(await auditCount(role())).toBe(audits);
    });

    it.each([
      ['a role mapped to a category', () => domestic],
      ['a fail-closed role', () => failClosed],
    ])('%s: each selection field refuses the whole edit and writes nothing (US5-43)', async (_who, role) => {
      const feed = await publishedFeed();
      const before = await feedRow(feed.id);
      const audits = await auditCount(role());
      for (const [label, body] of changes()) {
        const res = await send('PATCH', `${FEEDS}/${feed.id}`, role().cookies, body);
        expect(res.status, `${label}: ${res.raw}`).toBe(403);
        expectRefused(res, 'product_visibility_restricted_product_feed_selection_update');
      }
      expect(await feedRow(feed.id)).toEqual(before);
      expect(await auditCount(role())).toBe(audits);
    });

    it('a rename, a schedule or enabled change and the stored values re-sent are saved (US5-44)', async () => {
      for (const [who, role] of restricted()) {
        const feed = await publishedFeed();
        const renamed = await send('PATCH', `${FEEDS}/${feed.id}`, role.cookies, {
          name: `Renamed by ${who}`,
          selectionRule: { kind: 'all' },
          currencyCode: 'pln',
          pricePresentation: 'net',
          taxCountry: null,
          priceListId: null,
          languageCode: 'en-US',
          feedTemplateId: templateId,
          salesChannelId: channelId,
        });
        expect(renamed.status, `${who}: ${renamed.raw}`).toBe(200);
        expect(renamed.body.data.name).toBe(`Renamed by ${who}`);
        expect(renamed.body.data.countsWithheld).toBe(true);
        const toggled = await send('PATCH', `${FEEDS}/${feed.id}`, role.cookies, { enabled: false, schedule: null });
        expect(toggled.status, `${who}: ${toggled.raw}`).toBe(200);
        expect(toggled.body.data.enabled).toBe(false);
      }
    });

    it('T191: another administrator’s edit lands between the pre-handler and the write — the old value re-sent is refused, nothing written (maintainer ruling 2026-12-15)', async () => {
      const feeds = h.productFeeds.feeds;
      const original = feeds.findSelection;
      const otherRule = { kind: 'condition', field: { kind: 'builtin', key: 'brand' }, op: 'eq', values: ['other-admin'] };
      try {
        for (const [who, role] of restricted()) {
          const feed = await publishedFeed();
          let interleaved = 0;
          // The pre-handler's read returns the feed as it was; before the handler's write runs, the
          // platform administrator's edit of the rule commits.
          feeds.findSelection = async (feedId: string) => {
            const read = await original.call(feeds, feedId);
            if (feedId === feed.id && interleaved++ === 0) {
              const other = await send('PATCH', `${FEEDS}/${feed.id}`, ADMIN, { selectionRule: otherRule });
              expect(other.status, `${who}, the other edit: ${other.raw}`).toBe(200);
            }
            return read;
          };
          const audits = await auditCount(role);
          const res = await send('PATCH', `${FEEDS}/${feed.id}`, role.cookies, {
            name: `Renamed by ${who}`,
            selectionRule: { kind: 'all' },
          });
          feeds.findSelection = original;
          expect(interleaved, who).toBe(1);
          expectRefused(res, 'product_visibility_restricted_product_feed_selection_update');
          const row = await feedRow(feed.id);
          expect(row['selection_rule'], who).toEqual(otherRule);
          expect(row['name'], who).toBe('PVR refusal feed');
          expect(await auditCount(role), who).toBe(audits);
        }
      } finally {
        feeds.findSelection = original;
      }
    });

    it('a feed that does not exist answers 404 as today (US5-45)', async () => {
      for (const [who, role] of restricted()) {
        const res = await send('PATCH', `${FEEDS}/${randomUUID()}`, role.cookies, { currencyCode: 'EUR' });
        expect(res.status, `${who}: ${res.raw}`).toBe(404);
        expect(res.body.error.details?.reason).toBeUndefined();
      }
    });

    it('answers in the administrator’s stored language', async () => {
      const feed = await publishedFeed();
      for (const [, role] of restricted()) {
        for (const language of ['pl', 'en'] as const) {
          await speaking(role, language, async () => {
            expectRefused(await send('POST', `${FEEDS}/${feed.id}/generate`, role.cookies), 'product_visibility_restricted_product_feed_generate', language);
            expectRefused(
              await send('PATCH', `${FEEDS}/${feed.id}`, role.cookies, { currencyCode: 'EUR' }),
              'product_visibility_restricted_product_feed_selection_update',
              language,
            );
          });
        }
      }
    });

    it('unrestricted roles and the module off: generate queues a run and the edit is saved (US5-46)', async () => {
      const twin = await roleWith(h, FEED_PERMISSIONS, 'pvr_feed_d32_twin');
      const today = async (who: string, cookies: Record<string, string>) => {
        const feed = await publishedFeed();
        const runs = await runCount(feed.id);
        const generated = await send('POST', `${FEEDS}/${feed.id}/generate`, cookies);
        expect(generated.status, `${who}: ${generated.raw}`).toBe(202);
        expect(await runCount(feed.id)).toBe(runs + 1);
        const edited = await send('PATCH', `${FEEDS}/${feed.id}`, cookies, { selectionRule: { kind: 'condition', field: { kind: 'builtin', key: 'brand' }, op: 'eq', values: ['twin'] } });
        expect(edited.status, `${who}: ${edited.raw}`).toBe(200);
        expect(edited.body.data.selectionRule.values).toEqual(['twin']);
      };
      await today('the platform administrator', ADMIN);
      await today('an unmapped role that is not fail-closed', twin.cookies);
      for (const axis of ['deactivated', 'platform-unavailable'] as const) {
        await withModuleOff(MODULE, axis, async () => {
          for (const [who, role] of restricted()) await today(`${axis} — ${who}`, role.cookies);
        });
      }
    });

    it('a scheduled run of a feed goes on whoever last edited it (system scope)', async () => {
      const feed = await publishedFeed();
      const renamed = await send('PATCH', `${FEEDS}/${feed.id}`, domestic.cookies, { name: 'Edited by a restricted role' });
      expect(renamed.status, renamed.raw).toBe(200);
      const run = await h.productFeeds.generation.generateNow(feed.id, { trigger: 'scheduled' });
      expect(['completed', 'completed_with_warnings']).toContain(run.status);
    });
  });

  it('what existed before the mapping keeps working: public URL, runs and delivery (US5-23, D7, regression pin)', async () => {
    const role = await roleWith(h, FEED_PERMISSIONS, 'pvr_feed_d7');
    const feed = await publishedFeed(role.cookies);
    const rotated = await send('POST', `${FEEDS}/${feed.id}/token/rotate`, role.cookies);
    expect(rotated.status, rotated.raw).toBe(200);
    const token = rotated.body.data.token as string;
    const put = await send('PUT', `${FEEDS}/${feed.id}/delivery`, role.cookies, sftpTarget('/incoming/d7'));
    expect(put.status, put.raw).toBe(200);

    await map(role, { kind: 'category', categoryId });
    try {
      const served = await publicFetch(token);
      expect(served.statusCode, served.body.slice(0, 300)).toBe(200);
      expect(served.rawPayload.length).toBeGreaterThan(0);

      const sendsBefore = sftp.sends.length;
      const run = await h.productFeeds.generation.generateNow(feed.id, { trigger: 'manual' });
      expect(['completed', 'completed_with_warnings']).toContain(run.status);
      const sent = sftp.sends.slice(sendsBefore);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.bytes).toBeGreaterThan(0);
      expect(sent[0]!.target.directoryPath).toBe('/incoming/d7');

      // …and the role itself is refused the file and a new link.
      expectRefused(await send('GET', `${FEEDS}/${feed.id}/artefact`, role.cookies), 'product_visibility_restricted_product_feed_download');
      expectRefused(
        await send('POST', `${FEEDS}/${feed.id}/token/rotate`, role.cookies),
        'product_visibility_restricted_product_feed_token_rotate',
      );
      expect((await publicFetch(token)).statusCode).toBe(200);
    } finally {
      await map(role, null);
    }
  });
});
