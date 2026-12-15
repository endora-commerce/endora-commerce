import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { seedFeedPrices, setChannelStorefrontUrl } from '../../helpers/seed-product-feeds.js';
import {
  ADMIN,
  call,
  clearConfiguration,
  forgetTestRoles,
  roleWith,
  type TestRole,
} from '../../integration/product_visibility_rules/fixtures.js';

/**
 * `specs/202-product-visibility-rules/` T140 (FR-087, P2, TM-22; US5-19 – US5-21, US5-24 – US5-26) —
 * the wire shape and the placement of the five product feed refusals on their six routes.
 *
 * A restricted administrator (a role mapped to a visibility category, or fail-closed) holding
 * `product_feeds:write` is answered `403 FORBIDDEN` with `details` exactly `{ reason, code }` on
 * create, duplicate, token rotate, both file downloads (and the `HEAD` Fastify derives from each)
 * and the delivery target update. The refusal sits after the route's permission check and before
 * the params, the body, the feed and the run are read, so the answer is byte for byte the same for
 * an existing feed, an unknown one and a malformed id, and for a valid and a malformed body.
 *
 * Every other route of the module answers the restricted roles as it answers an unrestricted role
 * holding the same permissions (guard coverage), and a role without `product_feeds:write` gets
 * `requireAdmin`'s own `403`, with no visibility reason.
 *
 * T173 (D32, FR-110; US5-42 – US5-45) — generate is the sixth refused action, placed as the five;
 * a `PATCH` that changes a selection field is the seventh, refused after the stored feed is compared,
 * while a rename, or a body re-sending the stored values, passes.
 */

const FEEDS = '/api/v1/admin/product-feeds';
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

type Method = 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

interface Answer {
  status: number;
  raw: string;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- the envelope as the route answers it
  headers: Record<string, unknown>;
}

/** A host the outbound destination check lets through (`delivery-config.test.ts`). */
const sftpTarget = (directoryPath = '/incoming/feeds') => ({
  enabled: true,
  protocol: 'sftp',
  host: 'sftp.partner.example',
  username: 'acme',
  password: 'restricted-refusal-secret',
  directoryPath,
});

describe('product feeds — refusals for a restricted administrator [contract] (spec 202 T140)', () => {
  let h: BackendServerHandle;
  let templateId: string;
  let channelId: string;
  let categoryId: string;
  let categoryName: string;
  let feedId: string;
  let feedToken: string;
  let runId: string;
  let domestic: TestRole;
  let failClosed: TestRole;
  let unrestrictedTwin: TestRole;
  let withoutWrite: TestRole;

  const send = async (
    method: Method,
    url: string,
    cookies: Record<string, string>,
    payload?: unknown,
  ): Promise<Answer> => {
    const res = await h.app.inject({
      method,
      url,
      cookies,
      ...(payload !== undefined ? { payload: payload as never } : {}),
    });
    const raw = res.body;
    let body: unknown = null;
    if (raw && String(res.headers['content-type'] ?? '').includes('application/json')) body = JSON.parse(raw);
    return { status: res.statusCode, raw, body, headers: res.headers };
  };

  /** The answer without its per-request id, which every envelope carries. */
  const sameAnswer = (raw: string): string => {
    const parsed = JSON.parse(raw) as { error: Record<string, unknown> };
    delete parsed.error['requestId'];
    return JSON.stringify(parsed);
  };

  const feedBody = (over: Record<string, unknown> = {}) => ({
    name: 'Restricted refusal feed',
    slug: `pvr-feed-${randomUUID().slice(0, 8)}`,
    feedTemplateId: templateId,
    salesChannelId: channelId,
    languageCode: 'en-US',
    currencyCode: 'PLN',
    pricePresentation: 'net',
    ...over,
  });

  /** A feed the platform administrator creates; optionally with a stored delivery target. */
  const freshFeed = async (options: { withDelivery?: boolean } = {}): Promise<string> => {
    const created = await send('POST', FEEDS, ADMIN, feedBody());
    expect(created.status, created.raw).toBe(201);
    const id = created.body.data.feed.id as string;
    if (options.withDelivery) {
      const put = await send('PUT', `${FEEDS}/${id}/delivery`, ADMIN, sftpTarget());
      expect(put.status, put.raw).toBe(200);
    }
    return id;
  };

  const expectRefused = (res: Answer, code: Code, label: string) => {
    expect(res.status, `${label}: ${res.raw}`).toBe(403);
    expect(String(res.headers['content-type'] ?? ''), label).toContain('application/json');
    expect(res.headers['content-disposition'], label).toBeUndefined();
    expect(res.body.error.code, label).toBe('FORBIDDEN');
    expect(res.body.error.details, label).toEqual({ reason: REASON, code });
    expect(res.body.data, label).toBeUndefined();
    // No token, no URL and no category anywhere in the answer.
    expect(res.raw, label).not.toContain('"token"');
    expect(res.raw, label).not.toContain('"url"');
    expect(res.raw, label).not.toContain('issuedToken');
    expect(res.raw, label).not.toContain(feedToken);
    expect(res.raw, label).not.toContain(categoryName);
    expect(res.raw, label).not.toContain(categoryId);
  };

  const expectNotVisibilityRefusal = (res: Answer, label: string) => {
    const reason = (res.body as { error?: { details?: { reason?: unknown } } } | null)?.error?.details?.reason;
    expect(reason, `${label}: ${res.raw.slice(0, 300)}`).not.toBe(REASON);
  };

  /** The six refused routes, each as `(feed id, run id) → request`. */
  interface RefusedRoute {
    label: string;
    code: Code;
    method: Method;
    url: (id: string, run: string) => string;
    body?: () => Record<string, unknown>;
    malformedBody?: Record<string, unknown>;
    takesId: boolean;
    takesRun?: boolean;
  }
  const refused = (): RefusedRoute[] => [
    {
      label: 'create',
      code: 'product_visibility_restricted_product_feed_create',
      method: 'POST',
      url: () => FEEDS,
      body: () => feedBody(),
      malformedBody: { name: 42, slug: ['not', 'a', 'slug'] },
      takesId: false,
    },
    {
      label: 'duplicate',
      code: 'product_visibility_restricted_product_feed_duplicate',
      method: 'POST',
      url: (id) => `${FEEDS}/${id}/duplicate`,
      body: () => ({ name: 'Duplicated feed', slug: `pvr-dup-${randomUUID().slice(0, 8)}` }),
      malformedBody: { name: '', slug: 'Not A Slug!' },
      takesId: true,
    },
    {
      label: 'token rotate',
      code: 'product_visibility_restricted_product_feed_token_rotate',
      method: 'POST',
      url: (id) => `${FEEDS}/${id}/token/rotate`,
      takesId: true,
    },
    {
      label: 'run download',
      code: 'product_visibility_restricted_product_feed_download',
      method: 'GET',
      url: (id, run) => `${FEEDS}/${id}/runs/${run}/artefact`,
      takesId: true,
      takesRun: true,
    },
    {
      label: 'published download',
      code: 'product_visibility_restricted_product_feed_download',
      method: 'GET',
      url: (id) => `${FEEDS}/${id}/artefact`,
      takesId: true,
    },
    {
      label: 'delivery update',
      code: 'product_visibility_restricted_product_feed_delivery_update',
      method: 'PUT',
      url: (id) => `${FEEDS}/${id}/delivery`,
      body: () => sftpTarget('/incoming/changed'),
      malformedBody: { protocol: 'gopher', host: 42 },
      takesId: true,
    },
    {
      label: 'generate',
      code: 'product_visibility_restricted_product_feed_generate',
      method: 'POST',
      url: (id) => `${FEEDS}/${id}/generate`,
      takesId: true,
    },
  ];

  beforeAll(async () => {
    // The delivery routes mount only with `credentials`, which refuses a secret without a key;
    // the harness does not load `backend/.env` (as `delivery-config.test.ts`).
    process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] =
      process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] ?? randomBytes(32).toString('base64');
    h = await setupBackendServer();
    await clearConfiguration(h);
    await seedFeedPrices(h.em(), { code: `pvr_feed_refusals_${randomUUID().slice(0, 8)}` });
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
    const mapped = await call(h, 'PUT', `/role-mappings/${domestic.roleId}`, {
      payload: { target: { kind: 'category', categoryId } },
    });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
    // Unmapped and holding `rfqs:handle`: fail-closed (FR-023).
    failClosed = await roleWith(h, [...FEED_PERMISSIONS, 'rfqs:handle'], 'pvr_feed_fc');
    // The same feed permissions, unmapped and not fail-closed: today's answers.
    unrestrictedTwin = await roleWith(h, FEED_PERMISSIONS, 'pvr_feed_twin');
    withoutWrite = await roleWith(h, ['product_feeds:read'], 'pvr_feed_ro');

    const created = await send('POST', FEEDS, ADMIN, feedBody({ name: 'Shared refusal feed' }));
    expect(created.status, created.raw).toBe(201);
    feedId = created.body.data.feed.id;
    feedToken = created.body.data.issuedToken.token;
    const run = await h.productFeeds.generation.generateNow(feedId, { trigger: 'manual' });
    runId = run.id;

    // Delivery is mounted: otherwise every `PUT` case below would pass on a 404.
    const delivery = await send('GET', `${FEEDS}/${feedId}/delivery`, ADMIN);
    expect(delivery.status, delivery.raw).toBe(200);
    const stored = await send('PUT', `${FEEDS}/${feedId}/delivery`, ADMIN, sftpTarget());
    expect(stored.status, stored.raw).toBe(200);
  }, 5 * 60_000);

  afterAll(async () => {
    if (h) {
      await clearConfiguration(h);
      forgetTestRoles();
      await teardownBackendServer(h);
    }
  });

  const restricted = () =>
    [
      ['a role mapped to a category', domestic],
      ['a fail-closed role', failClosed],
    ] as const;

  describe('the seven routes refuse (FR-087, FR-110)', () => {
    it('answers 403 FORBIDDEN with exactly { reason, code }, JSON only, no file, token or URL', async () => {
      for (const [who, role] of restricted()) {
        for (const route of refused()) {
          const res = await send(route.method, route.url(feedId, runId), role.cookies, route.body?.());
          expectRefused(res, route.code, `${who} — ${route.label}`);
        }
      }
    });

    it('refuses HEAD on both downloads (the HEAD route Fastify exposes carries the pre-handler)', async () => {
      for (const [who, role] of restricted()) {
        for (const url of [`${FEEDS}/${feedId}/runs/${runId}/artefact`, `${FEEDS}/${feedId}/artefact`]) {
          const res = await send('HEAD', url, role.cookies);
          expect(res.status, `${who} — HEAD ${url}`).toBe(403);
          expect(res.headers['content-disposition'], `${who} — HEAD ${url}`).toBeUndefined();
        }
      }
    });
  });

  describe('a PATCH that changes what the file selects or prices is refused (T173, D32, FR-110)', () => {
    const SENTENCE =
      'Your role has limited product visibility, so it cannot change which products or prices a product feed holds. Ask an administrator with full product visibility.';
    const changes = (): Array<[string, Record<string, unknown>]> => [
      ['selectionRule', { selectionRule: { kind: 'condition', field: { kind: 'builtin', key: 'brand' }, op: 'eq', values: ['x'] } }],
      ['salesChannelId', { salesChannelId: randomUUID() }],
      ['priceListId', { priceListId: randomUUID() }],
      ['currencyCode', { currencyCode: 'EUR' }],
      ['pricePresentation', { pricePresentation: 'gross', taxCountry: 'PL' }],
      ['taxCountry', { taxCountry: 'DE' }],
      ['languageCode', { languageCode: 'pl' }],
      ['feedTemplateId', { feedTemplateId: randomUUID() }],
      ['a rename with a changed currency', { name: 'Renamed', currencyCode: 'EUR' }],
      ['an unparsable rule', { selectionRule: 'everything' }],
    ];

    it('answers 403 FORBIDDEN with exactly { reason, code } and the sentence, and writes nothing', async () => {
      const before = await send('GET', `${FEEDS}/${feedId}`, ADMIN);
      expect(before.status, before.raw).toBe(200);
      for (const [who, role] of restricted()) {
        for (const [label, body] of changes()) {
          const res = await send('PATCH', `${FEEDS}/${feedId}`, role.cookies, body);
          expectRefused(res, 'product_visibility_restricted_product_feed_selection_update', `${who} — ${label}`);
          expect(res.body.error.message, `${who} — ${label}`).toBe(SENTENCE);
        }
      }
      const after = await send('GET', `${FEEDS}/${feedId}`, ADMIN);
      expect(after.body.data.name).toBe(before.body.data.name);
      expect(after.body.data.currencyCode).toBe(before.body.data.currencyCode);
      expect(after.body.data.selectionRule).toEqual(before.body.data.selectionRule);
      expect(after.body.data.updatedAt).toBe(before.body.data.updatedAt);
    });

    it('a feed that does not exist answers as for the unrestricted twin', async () => {
      for (const [who, role] of restricted()) {
        const unknown = randomUUID();
        const res = await send('PATCH', `${FEEDS}/${unknown}`, role.cookies, { currencyCode: 'EUR' });
        const twin = await send('PATCH', `${FEEDS}/${unknown}`, unrestrictedTwin.cookies, { currencyCode: 'EUR' });
        expectNotVisibilityRefusal(res, who);
        expect(res.status, `${who}: ${res.raw}`).toBe(twin.status);
      }
    });

    it('the unrestricted twin saves the same changes', async () => {
      const id = await freshFeed();
      const res = await send('PATCH', `${FEEDS}/${id}`, unrestrictedTwin.cookies, { selectionRule: { kind: 'condition', field: { kind: 'builtin', key: 'brand' }, op: 'eq', values: ['twin'] } });
      expect(res.status, res.raw).toBe(200);
      expect(res.body.data.selectionRule.values).toEqual(['twin']);
    });
  });

  describe('the answer is the same whatever exists (P2)', () => {
    it('for an existing feed, an unknown UUID and a non-UUID id', async () => {
      for (const [who, role] of restricted()) {
        for (const route of refused().filter((r) => r.takesId)) {
          const answers = await Promise.all(
            [feedId, randomUUID(), 'not-a-uuid'].map((id) =>
              send(route.method, route.url(id, runId), role.cookies, route.body?.()),
            ),
          );
          expectRefused(answers[0]!, route.code, `${who} — ${route.label}`);
          for (const other of answers.slice(1)) {
            expect(other.status, `${who} — ${route.label}`).toBe(answers[0]!.status);
            expect(sameAnswer(other.raw), `${who} — ${route.label}`).toBe(sameAnswer(answers[0]!.raw));
          }
        }
      }
    });

    it('for an existing and an unknown run on the run download', async () => {
      const route = refused().find((r) => r.takesRun)!;
      for (const [who, role] of restricted()) {
        const existing = await send(route.method, route.url(feedId, runId), role.cookies);
        const unknown = await send(route.method, route.url(feedId, randomUUID()), role.cookies);
        const malformed = await send(route.method, route.url(feedId, 'not-a-run'), role.cookies);
        expectRefused(existing, route.code, `${who} — existing run`);
        for (const other of [unknown, malformed]) {
          expect(other.status, who).toBe(existing.status);
          expect(sameAnswer(other.raw), who).toBe(sameAnswer(existing.raw));
        }
      }
    });

    it('for a valid and a malformed body on create, duplicate and delivery update (the refusal precedes the body parse)', async () => {
      for (const [who, role] of restricted()) {
        for (const route of refused().filter((r) => r.malformedBody)) {
          const valid = await send(route.method, route.url(feedId, runId), role.cookies, route.body!());
          const malformed = await send(route.method, route.url(feedId, runId), role.cookies, route.malformedBody);
          const empty = await send(route.method, route.url(feedId, runId), role.cookies);
          expectRefused(valid, route.code, `${who} — ${route.label}`);
          for (const other of [malformed, empty]) {
            expect(other.status, `${who} — ${route.label}`).toBe(valid.status);
            expect(sameAnswer(other.raw), `${who} — ${route.label}`).toBe(sameAnswer(valid.raw));
          }
        }
      }
    });

    it('the platform administrator gets a 400 for the same malformed bodies (the bodies really are malformed)', async () => {
      for (const route of refused().filter((r) => r.malformedBody)) {
        const res = await send(route.method, route.url(feedId, runId), ADMIN, route.malformedBody);
        expect(res.status, `${route.label}: ${res.raw}`).toBe(400);
      }
    });
  });

  describe('the permission check comes first', () => {
    it('a role without product_feeds:write gets requireAdmin’s 403, with no visibility reason', async () => {
      for (const route of refused()) {
        const res = await send(route.method, route.url(feedId, runId), withoutWrite.cookies, route.body?.());
        expect(res.status, `${route.label}: ${res.raw}`).toBe(403);
        expectNotVisibilityRefusal(res, route.label);
      }
    });
  });

  describe('every other route is unchanged for a restricted role (guard coverage, regression pins)', () => {
    /**
     * Each route is answered for the restricted role and for an unrestricted role holding the same
     * permissions; the two statuses agree and the restricted answer carries no visibility reason.
     * A route that changes state gets its own feed per caller, and so do generate (a queued manual
     * run may refuse a second one; the harness runs no worker) and the delivery test (rate-limited per
     * feed).
     */
    interface PinnedRoute {
      label: string;
      method: Method;
      fresh?: { withDelivery?: boolean };
      url: (id: string, run: string) => string;
      body?: () => Record<string, unknown>;
    }
    const pinned = (): PinnedRoute[] => [
      { label: 'GET list', method: 'GET', url: () => FEEDS },
      { label: 'GET detail', method: 'GET', url: (id) => `${FEEDS}/${id}` },
      { label: 'PATCH', method: 'PATCH', url: (id) => `${FEEDS}/${id}`, body: () => ({ name: 'Renamed by a pin' }) },
      // T173 (D32) — the stored selection fields re-sent, in another spelling: not a change.
      {
        label: 'PATCH re-sending the stored selection',
        method: 'PATCH',
        url: (id) => `${FEEDS}/${id}`,
        body: () => ({
          name: 'Renamed with its selection',
          selectionRule: { kind: 'all' },
          currencyCode: 'pln',
          pricePresentation: 'net',
          salesChannelId: channelId.toUpperCase(),
          feedTemplateId: templateId,
          languageCode: 'en-US',
        }),
      },
      { label: 'PATCH schedule and enabled', method: 'PATCH', fresh: {}, url: (id) => `${FEEDS}/${id}`, body: () => ({ schedule: null, enabled: false }) },
      { label: 'DELETE', method: 'DELETE', fresh: {}, url: (id) => `${FEEDS}/${id}` },
      { label: 'token revoke', method: 'POST', fresh: {}, url: (id) => `${FEEDS}/${id}/token/revoke` },
      { label: 'runs', method: 'GET', url: (id) => `${FEEDS}/${id}/runs` },
      { label: 'run detail', method: 'GET', url: (id, run) => `${FEEDS}/${id}/runs/${run}` },
      { label: 'run issues', method: 'GET', url: (id, run) => `${FEEDS}/${id}/runs/${run}/issues` },
      { label: 'run issues export', method: 'GET', url: (id, run) => `${FEEDS}/${id}/runs/${run}/issues/export` },
      {
        label: 'selection preview',
        method: 'POST',
        url: () => '/api/v1/admin/feed-previews/selection',
        body: () => ({ salesChannelId: channelId, selectionRule: null }),
      },
      {
        label: 'template duplicate',
        method: 'POST',
        url: () => `/api/v1/admin/feed-templates/${templateId}/duplicate`,
        body: () => ({ name: `Pinned template ${randomUUID().slice(0, 8)}` }),
      },
      { label: 'delivery GET', method: 'GET', url: (id) => `${FEEDS}/${id}/delivery` },
      { label: 'delivery attempts', method: 'GET', url: (id) => `${FEEDS}/${id}/delivery/attempts` },
      { label: 'delivery DELETE', method: 'DELETE', fresh: { withDelivery: true }, url: (id) => `${FEEDS}/${id}/delivery` },
      { label: 'delivery test', method: 'POST', fresh: { withDelivery: true }, url: (id) => `${FEEDS}/${id}/delivery/test`, body: () => ({}) },
    ];

    it('answers as for an unrestricted role with the same permissions, never with the visibility reason', async () => {
      for (const route of pinned()) {
        const answers: Array<[string, Answer]> = [];
        for (const [who, role] of [...restricted(), ['the unrestricted twin', unrestrictedTwin] as const]) {
          const id = route.fresh ? await freshFeed(route.fresh) : feedId;
          answers.push([who, await send(route.method, route.url(id, runId), role.cookies, route.body?.())]);
        }
        const twin = answers[answers.length - 1]![1];
        for (const [who, res] of answers) {
          expectNotVisibilityRefusal(res, `${who} — ${route.label}`);
          expect(res.status, `${who} — ${route.label}: ${res.raw.slice(0, 300)}`).toBe(twin.status);
        }
      }
    });
  });
});
