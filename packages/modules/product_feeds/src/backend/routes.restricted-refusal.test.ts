import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { registerProductFeedsAdminRoutes, type ProductFeedsAdminRoutesDeps } from './routes.admin.js';
import { registerProductFeedsDeliveryRoutes, type ProductFeedsDeliveryRoutesDeps } from './routes.delivery.js';
import { registerProductFeedsTemplateRoutes, type ProductFeedsTemplateRoutesDeps } from './routes.templates.js';
import {
  createProductFeedRefusal,
  createProductFeedSelectionRefusal,
  createProductFeedViewer,
} from './product-visibility-refusal.js';

/**
 * `specs/202-product-visibility-rules/` T142 (FR-087, P2, TM-22) — where the refusal sits, without a
 * database: the admin and delivery routes registered over dependencies that record every use and
 * throw. A restricted administrator gets the refusal on exactly six routes (and the `HEAD` of both
 * downloads) with no dependency touched, after `requireAdmin` and before anything else; every other
 * route reaches its handler as before. The database-backed proof is
 * `backend/test/contract/product_feeds/restricted-refusals.contract.test.ts` and
 * `backend/test/integration/product_feeds/product-visibility-refusals.test.ts`.
 *
 * T150 / T151 / T152 (FR-105 – FR-107, R9-W1) — the routes that read the acting administrator's
 * product visibility in the handler: the token view (list, detail, `PATCH`, revoke, and create and
 * duplicate for whoever passes the refusal) and the narrower (both previews, the issue list and the
 * issue export). Each asks the viewer once, first in the handler — before the params, the body and
 * any dependency — and lets a failure through uncaught, so a read failure answers a 5xx and touches
 * nothing; the export resolves the narrower before it sets any header.
 *
 * T172 (D32, FR-110) — generate joins the refused routes; `PATCH` asks a refusal of its own second,
 * which reads the stored feed only for a restricted caller whose body carries a selection field.
 */

const FEED = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const BASE = '/api/v1/admin/product-feeds';

const REFUSED: Array<{ method: 'GET' | 'HEAD' | 'POST' | 'PUT'; url: string; code: string; payload?: unknown }> = [
  { method: 'POST', url: BASE, code: 'product_visibility_restricted_product_feed_create', payload: { name: 42 } },
  { method: 'POST', url: `${BASE}/${FEED}/duplicate`, code: 'product_visibility_restricted_product_feed_duplicate', payload: {} },
  { method: 'POST', url: `${BASE}/not-a-uuid/token/rotate`, code: 'product_visibility_restricted_product_feed_token_rotate' },
  { method: 'GET', url: `${BASE}/${FEED}/runs/${RUN}/artefact`, code: 'product_visibility_restricted_product_feed_download' },
  { method: 'HEAD', url: `${BASE}/${FEED}/runs/${RUN}/artefact`, code: 'product_visibility_restricted_product_feed_download' },
  { method: 'GET', url: `${BASE}/${FEED}/artefact`, code: 'product_visibility_restricted_product_feed_download' },
  { method: 'HEAD', url: `${BASE}/${FEED}/artefact`, code: 'product_visibility_restricted_product_feed_download' },
  { method: 'PUT', url: `${BASE}/${FEED}/delivery`, code: 'product_visibility_restricted_product_feed_delivery_update', payload: { protocol: 'gopher' } },
  // T172 (D32, FR-110) — before the params: a malformed id answers the refusal too.
  { method: 'POST', url: `${BASE}/not-a-uuid/generate`, code: 'product_visibility_restricted_product_feed_generate' },
  { method: 'POST', url: `${BASE}/${FEED}/generate`, code: 'product_visibility_restricted_product_feed_generate' },
];

const UNGUARDED: Array<{ method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; url: string; payload?: unknown }> = [
  { method: 'DELETE', url: `${BASE}/${FEED}` },
  { method: 'GET', url: `${BASE}/${FEED}/delivery` },
  { method: 'DELETE', url: `${BASE}/${FEED}/delivery` },
  { method: 'GET', url: `${BASE}/${FEED}/delivery/attempts` },
  { method: 'POST', url: `${BASE}/${FEED}/delivery/test`, payload: {} },
];

/**
 * FR-105 — the routes that answer a token view. Each payload or params is malformed on purpose: a
 * handler that parsed before asking the viewer would answer `400`/`404` where a failing viewer must
 * answer `5xx`.
 */
const LINK_VIEW: Array<{ method: 'GET' | 'POST' | 'PATCH'; url: string; payload?: unknown }> = [
  { method: 'GET', url: `${BASE}?limit=nope` },
  { method: 'GET', url: `${BASE}/not-a-uuid` },
  { method: 'POST', url: `${BASE}/not-a-uuid/token/revoke` },
];

/**
 * T162 (FR-109, D31) — the run reads that carry recorded counts ask the viewer too. Malformed on
 * purpose, as above.
 */
const COUNTS_VIEW: Array<{ method: 'GET'; url: string }> = [
  { method: 'GET', url: `${BASE}/not-a-uuid/runs?limit=nope` },
  { method: 'GET', url: `${BASE}/not-a-uuid/runs/not-a-uuid` },
];

/**
 * Create, duplicate and (T172, D32) `PATCH` ask too, after the refusal let an unrestricted
 * administrator through.
 */
const LINK_VIEW_AFTER_REFUSAL: Array<{ method: 'POST' | 'PATCH'; url: string; payload?: unknown }> = [
  { method: 'POST', url: BASE, payload: { name: 42 } },
  { method: 'POST', url: `${BASE}/${FEED}/duplicate`, payload: { slug: 'Not A Slug' } },
  { method: 'PATCH', url: `${BASE}/${FEED}`, payload: { name: 42 } },
];

/** FR-106 / FR-107 (R9-W1) — the routes read through the narrower. */
const NARROWED: Array<{ method: 'GET' | 'POST'; url: string; payload?: unknown; label: string }> = [
  { label: 'selection preview', method: 'POST', url: '/api/v1/admin/feed-previews/selection', payload: { salesChannelId: 'nope' } },
  { label: 'template preview', method: 'POST', url: '/api/v1/admin/feed-previews/template', payload: { draft: 42 } },
  { label: 'issue list', method: 'GET', url: `${BASE}/${FEED}/runs/not-a-uuid/issues?severity=nope` },
  { label: 'issue export', method: 'GET', url: `${BASE}/${FEED}/runs/not-a-uuid/issues/export` },
];

let app: FastifyInstance | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
});

/** A dependency whose every member records its use and throws. */
function tripwire<T>(name: string, used: string[]): T {
  return new Proxy(
    {},
    {
      get: (_target, member) => {
        if (member === 'then') return undefined;
        return () => {
          used.push(`${name}.${String(member)}`);
          throw new Error(`${name}.${String(member)} reached`);
        };
      },
    },
  ) as T;
}

interface ViewerAnswer {
  /** What the viewer's restriction answers, or the error it rejects with. */
  restricted?: boolean | Error;
  narrower?: 'none' | 'narrows' | Error;
}

async function appFor(
  restricted: boolean,
  viewerAnswer: ViewerAnswer = {},
  feedsOverride?: ProductFeedsAdminRoutesDeps['feeds'],
) {
  const order: string[] = [];
  const used: string[] = [];
  // One log for the viewer and every dependency, so "the viewer first" is an order, not a guess.
  const events: string[] = [];
  const recordingUse = new Proxy(used, {
    get: (target, member) =>
      member === 'push'
        ? (...items: string[]) => {
            events.push(...items);
            return target.push(...items);
          }
        : Reflect.get(target, member),
  });
  const viewer = createProductFeedViewer({
    restriction: {
      isRestricted: async () => {
        events.push('viewer.isRestricted');
        const answer = viewerAnswer.restricted ?? restricted;
        if (answer instanceof Error) throw answer;
        return answer;
      },
      narrowerFor: async () => {
        events.push('viewer.narrowerFor');
        const answer = viewerAnswer.narrower ?? (restricted ? 'narrows' : 'none');
        if (answer instanceof Error) throw answer;
        return answer === 'none'
          ? null
          : {
              visible: async () => {
                events.push('narrower.visible');
                return { productIds: new Set<string>(), variantIds: new Set<string>() };
              },
            };
      },
    },
    resolveAdminUserId: () => '33333333-3333-4333-8333-333333333333',
    log: { warn: () => undefined },
  });
  const requireAdmin = ((permission?: string) => async () => {
    order.push(`requireAdmin:${permission}`);
  }) as unknown as RequireAdminFactory;
  const refuseRestricted = createProductFeedRefusal({
    restriction: {
      isRestricted: async () => {
        order.push('isRestricted');
        return restricted;
      },
    },
    resolveAdminUserId: (request: FastifyRequest) => {
      void request;
      return '33333333-3333-4333-8333-333333333333';
    },
    log: { warn: () => undefined },
  });
  // T172 (D32, FR-110) — the stored feed is `{ currencyCode: 'PLN', … }`; its read is recorded in
  // `order`, never in `used`, so "no dependency touched" stays a statement about the handler.
  const refuseRestrictedSelectionChange = createProductFeedSelectionRefusal({
    restriction: {
      isRestricted: async () => {
        order.push('isRestricted');
        return restricted;
      },
    },
    resolveAdminUserId: () => '33333333-3333-4333-8333-333333333333',
    log: { warn: () => undefined },
    storedSelection: async (feedId) => {
      order.push(`storedSelection:${feedId}`);
      return feedId === FEED
        ? {
            selectionRule: { kind: 'all' },
            salesChannelId: '44444444-4444-4444-8444-444444444444',
            priceListId: null,
            currencyCode: 'PLN',
            pricePresentation: 'gross',
            taxCountry: 'PL',
            languageCode: 'pl',
            feedTemplateId: '55555555-5555-4555-8555-555555555555',
          }
        : null;
    },
  });
  const instance = Fastify();
  // The platform envelope's shape, for what these assertions read.
  instance.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send({ error: { code: error.code, details: error.details ?? null } });
    }
    return reply.status(500).send({ error: { code: 'INTERNAL', details: null } });
  });
  await registerProductFeedsAdminRoutes(instance, {
    requireAdmin,
    refuseRestricted,
    refuseRestrictedSelectionChange,
    viewer,
    emFactory: tripwire<ProductFeedsAdminRoutesDeps['emFactory']>('emFactory', recordingUse),
    feeds: feedsOverride ?? tripwire<ProductFeedsAdminRoutesDeps['feeds']>('feeds', recordingUse),
    selection: tripwire<ProductFeedsAdminRoutesDeps['selection']>('selection', recordingUse),
    catalogProducts: tripwire<ProductFeedsAdminRoutesDeps['catalogProducts']>('catalogProducts', recordingUse),
    artefactStore: tripwire<ProductFeedsAdminRoutesDeps['artefactStore']>('artefactStore', recordingUse),
    tokenCache: tripwire<ProductFeedsAdminRoutesDeps['tokenCache']>('tokenCache', recordingUse),
    enqueueRun: async () => {
      recordingUse.push('enqueueRun');
    },
  });
  await registerProductFeedsDeliveryRoutes(instance, {
    requireAdmin,
    refuseRestricted,
    config: tripwire<ProductFeedsDeliveryRoutesDeps['config']>('config', recordingUse),
    delivery: tripwire<ProductFeedsDeliveryRoutesDeps['delivery']>('delivery', recordingUse),
  });
  await registerProductFeedsTemplateRoutes(instance, {
    requireAdmin,
    viewer,
    templates: tripwire<ProductFeedsTemplateRoutesDeps['templates']>('templates', recordingUse),
    io: tripwire<ProductFeedsTemplateRoutesDeps['io']>('io', recordingUse),
    preview: tripwire<ProductFeedsTemplateRoutesDeps['preview']>('preview', recordingUse),
    listProductFieldDefinitions: async () => {
      recordingUse.push('listProductFieldDefinitions');
      throw new Error('listProductFieldDefinitions reached');
    },
  });
  app = instance;
  return { app: instance, order, used, events };
}

const inject = (server: FastifyInstance, route: { method: string; url: string; payload?: unknown }) =>
  server.inject({
    method: route.method as 'GET',
    url: route.url,
    ...(route.payload !== undefined ? { payload: route.payload as never } : {}),
  });

describe('product feed routes — where the restricted-visibility refusal sits (spec 202 FR-087)', () => {
  it('refuses the six routes and both HEADs, after the write permission and before any dependency', async () => {
    const { app: server, order, used } = await appFor(true);
    for (const route of REFUSED) {
      order.length = 0;
      const res = await server.inject({ method: route.method, url: route.url, ...(route.payload ? { payload: route.payload } : {}) });
      const label = `${route.method} ${route.url}`;
      expect(res.statusCode, label).toBe(403);
      if (route.method !== 'HEAD') {
        expect(res.json().error, label).toEqual({
          code: 'FORBIDDEN',
          details: { reason: 'product_visibility_restricted', code: route.code },
        });
      }
      expect(order, label).toEqual(['requireAdmin:product_feeds:write', 'isRestricted']);
    }
    expect(used).toEqual([]);
  });

  it('leaves every other route to its handler, and never asks the restriction', async () => {
    const { app: server, order, events } = await appFor(true);
    for (const route of UNGUARDED) {
      order.length = 0;
      events.length = 0;
      const res = await server.inject({ method: route.method, url: route.url, ...(route.payload ? { payload: route.payload } : {}) });
      const label = `${route.method} ${route.url}`;
      expect(res.body, label).not.toContain('product_visibility_restricted');
      expect(order, label).not.toContain('isRestricted');
      expect(events.filter((e) => e.startsWith('viewer.')), label).toEqual([]);
    }
  });

  describe('the token view (FR-105)', () => {
    it.each([true, false])('restricted=%s: list, detail and revoke ask the viewer once, first in the handler, and never refuse', async (restricted) => {
      const { app: server, order, events } = await appFor(restricted);
      for (const route of LINK_VIEW) {
        order.length = 0;
        events.length = 0;
        const res = await inject(server, route);
        const label = `${route.method} ${route.url}`;
        expect(res.body, label).not.toContain('product_visibility_restricted');
        expect(order, label).not.toContain('isRestricted');
        expect(events[0], label).toBe('viewer.isRestricted');
        expect(events.filter((e) => e.startsWith('viewer.')), label).toEqual(['viewer.isRestricted']);
      }
    });

    it('an unrestricted administrator’s create, duplicate and PATCH ask the viewer once, after the refusal and before anything else', async () => {
      const { app: server, order, events } = await appFor(false);
      for (const route of LINK_VIEW_AFTER_REFUSAL) {
        order.length = 0;
        events.length = 0;
        await inject(server, route);
        const label = `${route.method} ${route.url}`;
        expect(order, label).toEqual(['requireAdmin:product_feeds:write', 'isRestricted']);
        expect(events[0], label).toBe('viewer.isRestricted');
        expect(events.filter((e) => e === 'viewer.isRestricted'), label).toHaveLength(1);
      }
    });

    it('a viewer that rejects ⇒ 5xx before the params, the body or any dependency (TM-22: not caught)', async () => {
      const { app: server, used } = await appFor(false, { restricted: new Error('scope read failed') });
      for (const route of [...LINK_VIEW, ...LINK_VIEW_AFTER_REFUSAL]) {
        const res = await inject(server, route);
        const label = `${route.method} ${route.url}`;
        expect(res.statusCode, `${label}: ${res.body}`).toBeGreaterThanOrEqual(500);
        expect(res.body, label).not.toContain('VALIDATION_FAILED');
      }
      expect(used).toEqual([]);
    });
  });

  describe('the recorded counts (FR-109, D31)', () => {
    it.each([true, false])('restricted=%s: the runs list and the run detail ask the viewer once, first in the handler, and never refuse', async (restricted) => {
      const { app: server, order, events } = await appFor(restricted);
      for (const route of COUNTS_VIEW) {
        order.length = 0;
        events.length = 0;
        const res = await inject(server, route);
        const label = `${route.method} ${route.url}`;
        expect(res.body, label).not.toContain('product_visibility_restricted');
        expect(order, label).not.toContain('isRestricted');
        expect(events[0], label).toBe('viewer.isRestricted');
        expect(events.filter((e) => e.startsWith('viewer.')), label).toEqual(['viewer.isRestricted']);
      }
    });

    it('a viewer that rejects ⇒ 5xx before the params or any dependency (TM-22: not caught)', async () => {
      const { app: server, used } = await appFor(false, { restricted: new Error('scope read failed') });
      for (const route of COUNTS_VIEW) {
        const res = await inject(server, route);
        const label = `${route.method} ${route.url}`;
        expect(res.statusCode, `${label}: ${res.body}`).toBeGreaterThanOrEqual(500);
        expect(res.body, label).not.toContain('VALIDATION_FAILED');
      }
      expect(used).toEqual([]);
    });
  });

  describe('the narrowed reads (FR-106, FR-107; R9-W1)', () => {
    it.each([true, false])('restricted=%s: each asks the narrower once, first in the handler, before any dependency', async (restricted) => {
      const { app: server, events } = await appFor(restricted);
      for (const route of NARROWED) {
        events.length = 0;
        await inject(server, route);
        expect(events[0], route.label).toBe('viewer.narrowerFor');
        expect(events.filter((e) => e.startsWith('viewer.')), route.label).toEqual(['viewer.narrowerFor']);
      }
    });

    it('a narrower read that rejects ⇒ 5xx, no dependency touched, uncaught', async () => {
      const { app: server, used } = await appFor(true, { narrower: new Error('scope read failed') });
      for (const route of NARROWED) {
        const res = await inject(server, route);
        expect(res.statusCode, `${route.label}: ${res.body}`).toBeGreaterThanOrEqual(500);
        expect(res.body, route.label).not.toContain('VALIDATION_FAILED');
      }
      expect(used).toEqual([]);
    });

    it('the export resolves the narrower before any header: a failure is a JSON envelope, not a half-written CSV', async () => {
      const { app: server } = await appFor(true, { narrower: new Error('scope read failed') });
      const res = await server.inject({ method: 'GET', url: `${BASE}/${FEED}/runs/${RUN}/issues/export` });
      expect(res.statusCode).toBeGreaterThanOrEqual(500);
      expect(String(res.headers['content-type'])).toContain('application/json');
      expect(String(res.headers['content-type'])).not.toContain('text/csv');
      expect(res.headers['content-disposition']).toBeUndefined();
      expect(res.body).not.toContain('severity,reason');
      expect(res.json().error.code).toBe('INTERNAL');
    });
  });

  describe('the selection update (T172, D32, FR-110)', () => {
    it('restricted: a changed selection field is refused after the write permission and the stored feed, before the viewer and any dependency', async () => {
      const { app: server, order, used, events } = await appFor(true);
      for (const payload of [{ currencyCode: 'EUR' }, { name: 'Renamed', selectionRule: { kind: 'nope' } }, { feedTemplateId: 'not-a-uuid' }]) {
        order.length = 0;
        events.length = 0;
        const res = await inject(server, { method: 'PATCH', url: `${BASE}/${FEED}`, payload });
        const label = JSON.stringify(payload);
        expect(res.statusCode, label).toBe(403);
        expect(res.json().error, label).toEqual({
          code: 'FORBIDDEN',
          details: { reason: 'product_visibility_restricted', code: 'product_visibility_restricted_product_feed_selection_update' },
        });
        expect(order, label).toEqual(['requireAdmin:product_feeds:write', 'isRestricted', `storedSelection:${FEED}`]);
        expect(events, label).toEqual([]);
      }
      expect(used).toEqual([]);
    });

    it('restricted: a rename, or the stored values re-sent, reaches the handler', async () => {
      const { app: server, order, events } = await appFor(true);
      for (const payload of [{ name: 'Renamed' }, { name: 'Renamed', currencyCode: 'pln', taxCountry: 'pl', selectionRule: { kind: 'all' } }]) {
        order.length = 0;
        events.length = 0;
        const res = await inject(server, { method: 'PATCH', url: `${BASE}/${FEED}`, payload });
        const label = JSON.stringify(payload);
        expect(res.body, label).not.toContain('product_visibility_restricted');
        expect(order[0], label).toBe('requireAdmin:product_feeds:write');
        expect(events[0], label).toBe('viewer.isRestricted');
      }
    });

    it('restricted: a feed that does not exist is left to the handler, as today', async () => {
      const { app: server, order } = await appFor(true);
      const res = await inject(server, {
        method: 'PATCH',
        url: `${BASE}/66666666-6666-4666-8666-666666666666`,
        payload: { currencyCode: 'EUR' },
      });
      expect(res.body).not.toContain('product_visibility_restricted');
      expect(order).toEqual(['requireAdmin:product_feeds:write', 'isRestricted', 'storedSelection:66666666-6666-4666-8666-666666666666']);
    });

    /** T190 (D32, maintainer ruling 2026-12-15) — a `feeds` that records what `update` is handed. */
    const recordingFeeds = () => {
      const updates: Array<{ id: string; body: unknown; options: unknown }> = [];
      const feeds = {
        update: async (id: string, body: unknown, options?: unknown) => {
          updates.push({ id, body, options });
          throw new Error('stop after update');
        },
      } as unknown as ProductFeedsAdminRoutesDeps['feeds'];
      return { feeds, updates };
    };

    it('T190 restricted: the PATCH that passes the pre-handler hands update the in-write guard from the same restriction read', async () => {
      const { feeds, updates } = recordingFeeds();
      const { app: server, events } = await appFor(true, {}, feeds);
      await inject(server, { method: 'PATCH', url: `${BASE}/${FEED}`, payload: { name: 'Renamed', currencyCode: 'pln' } });
      expect(updates).toHaveLength(1);
      expect(updates[0]!.body).toEqual({ name: 'Renamed', currencyCode: 'pln' });
      expect(updates[0]!.options).toEqual({ selectionWrite: { refuseChange: expect.any(Function) } });
      expect(events.filter((e) => e === 'viewer.isRestricted')).toHaveLength(1);
    });

    it('T190 unrestricted: update is handed no guard (SC-003)', async () => {
      const { feeds, updates } = recordingFeeds();
      const { app: server } = await appFor(false, {}, feeds);
      await inject(server, { method: 'PATCH', url: `${BASE}/${FEED}`, payload: { currencyCode: 'EUR' } });
      expect(updates).toHaveLength(1);
      expect(updates[0]!.options).toEqual({ selectionWrite: null });
    });

    it('unrestricted: a changed selection field reaches the handler and no stored feed is read', async () => {
      const { app: server, order } = await appFor(false);
      const res = await inject(server, { method: 'PATCH', url: `${BASE}/${FEED}`, payload: { currencyCode: 'EUR' } });
      expect(res.body).not.toContain('product_visibility_restricted');
      expect(order).toEqual(['requireAdmin:product_feeds:write', 'isRestricted']);
    });
  });

  it('an unrestricted administrator reaches the handlers of the six routes', async () => {
    const { app: server, used } = await appFor(false);
    for (const route of REFUSED.filter((r) => r.method !== 'HEAD')) {
      const res = await server.inject({ method: route.method, url: route.url, ...(route.payload ? { payload: route.payload } : {}) });
      expect(res.body, `${route.method} ${route.url}`).not.toContain('product_visibility_restricted');
    }
    // The handlers ran: the ones with a valid id and no body reached their dependencies.
    expect(used.length).toBeGreaterThan(0);
  });
});
