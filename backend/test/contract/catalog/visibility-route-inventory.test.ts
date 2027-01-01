import { randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  EntityExtensionLoaderRegistry,
  composeModules,
  createRootContainer,
} from '@endora-commerce/platform/composition';
import { createSchemaExtensionReads } from '@endora-commerce/platform/db';
import { EventBus } from '@endora-commerce/platform/events';
import type { SchemaExtensionReads } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import {
  createSoftDeletedHiddenProduct,
  productFingerprint,
  setupCatalogVisibilityFixture,
  type CatalogVisibilityFixture,
} from '../../helpers/catalog-visibility-fixture.js';
import { ADMIN } from '../../integration/product_visibility_rules/fixtures.js';
import { productParamOf } from '../../../../packages/modules/catalog/dist/backend/hidden-product-guard.js';

/**
 * Spec 202 T036 (TM-1, TM-5; research R-7) — **a hidden product answers exactly as a product
 * that does not exist**, on every `/api/v1/admin/catalog/**` route, asked of the running server.
 *
 * The route table is the one Fastify built (the OpenAPI document), so a route added later is
 * covered by construction: it is either exercised here as a by-id route, covered by a named
 * collection test, or on {@link PRODUCT_FREE} with the reason it carries no product. The three
 * lists are two-way — an entry naming no mounted route fails too.
 *
 * Per by-id route and method, and per request shape (valid, schema-invalid body, schema-invalid
 * query, semantically invalid body where the route has one, HEAD on a GET), a restricted
 * administrator asking for the hidden product gets the **same envelope** as for a random id
 * that names nothing: status, `error.code`, message, `details`, and every header but the request
 * id and the date. Nothing is written to the hidden product, and a spy pre-interceptor on a
 * product route never sees its id. The platform administrator's answers are unchanged.
 *
 * FR-088 — the same holds for a **soft-deleted** product the rules hide (several handlers read
 * deleted rows), and the restricted caller's answer for a missing id is the one the platform
 * administrator gets from the handler, so the guard's not-found table cannot drift.
 */

const PREFIX = '/api/v1/admin/catalog/';
const SPY_MODULE = 'visibility_spy_fixture';
/** A Page Builder content attribute, created in `beforeAll`: its value is refused on a product write. */
const CONTENT_KEY = `cvr_content_${randomUUID().slice(0, 8)}`;

/**
 * Routes that carry no product, with why. Reviewed: an aggregate that counts products
 * (category / attribute-set `productCount`, attribute usage) is **not** here — those are
 * narrowed in Phase 5b (T047) and listed under {@link COLLECTION_ROUTES}.
 */
const PRODUCT_FREE: Readonly<Record<string, string>> = {
  'GET /api/v1/admin/catalog/attachment-types': 'attachment type dictionary',
  'POST /api/v1/admin/catalog/attachment-types': 'attachment type dictionary',
  'PATCH /api/v1/admin/catalog/attachment-types/:id': 'attachment type dictionary',
  'DELETE /api/v1/admin/catalog/attachment-types/:id': 'attachment type dictionary',
  'GET /api/v1/admin/catalog/attributes': 'attribute definitions',
  'POST /api/v1/admin/catalog/attributes': 'attribute definitions',
  'GET /api/v1/admin/catalog/attributes/by-flag': 'attribute definitions',
  'GET /api/v1/admin/catalog/attributes/:idOrKey': 'attribute definition',
  'PATCH /api/v1/admin/catalog/attributes/:idOrKey': 'attribute definition',
  'DELETE /api/v1/admin/catalog/attributes/:idOrKey': 'attribute definition (an in-use refusal is narrowed in T047)',
  'GET /api/v1/admin/catalog/attributes/:attributeId/options': 'attribute options',
  'POST /api/v1/admin/catalog/attributes/:attributeId/options': 'attribute options',
  'PATCH /api/v1/admin/catalog/attributes/:attributeId/options/:optionId': 'attribute options',
  'DELETE /api/v1/admin/catalog/attributes/:attributeId/options/:optionId': 'attribute options',
  'POST /api/v1/admin/catalog/attribute-sets': 'attribute set definition',
  'PATCH /api/v1/admin/catalog/attribute-sets/:id': 'attribute set definition',
  'POST /api/v1/admin/catalog/attribute-sets/:id/attributes': 'attribute set membership',
  'DELETE /api/v1/admin/catalog/attribute-sets/:id/attributes/:attributeId': 'attribute set membership',
  'POST /api/v1/admin/catalog/categories': 'category tree',
  'PATCH /api/v1/admin/catalog/categories/:id': 'category tree',
  'DELETE /api/v1/admin/catalog/categories/:id': 'category tree',
  'GET /api/v1/admin/catalog/categories/:id/content': 'category page content',
  'PUT /api/v1/admin/catalog/categories/:id/content': 'category page content',
  'GET /api/v1/admin/catalog/categories/:id/url-keys': 'category URL keys (feature 214)',
  'GET /api/v1/admin/catalog/categories/:id/channel-visibility': 'a category on each sales channel (issue #2680)',
  'POST /api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable': 'category upgrade record (feature 214)',
  'POST /api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable/undo': 'category upgrade record (feature 214)',
  'GET /api/v1/admin/catalog/products/list-views': 'saved views of the list (filters, not products)',
  'POST /api/v1/admin/catalog/products/list-views': 'saved views of the list (filters, not products)',
  'PATCH /api/v1/admin/catalog/products/list-views/:id': 'saved views of the list (filters, not products)',
  'DELETE /api/v1/admin/catalog/products/list-views/:id': 'saved views of the list (filters, not products)',
  'POST /api/v1/admin/catalog/products': 'creates a product; nothing existing is read',
};

/**
 * Routes that answer about many products, each exercised by the named test (Phase 5a / 5b). The
 * inventory holds that they are mounted and accounted for; the named file holds the narrowing.
 */
const COLLECTION_ROUTES: Readonly<Record<string, string>> = {
  'GET /api/v1/admin/catalog/products': 'test/integration/catalog/visibility-list.test.ts',
  'POST /api/v1/admin/catalog/products/resolve-ids': 'test/integration/catalog/visibility-list.test.ts',
  'POST /api/v1/admin/catalog/products/batch-by-id': 'test/integration/catalog/visibility-list.test.ts',
  'POST /api/v1/admin/catalog/products/bulk-update': 'test/integration/catalog/bulk-operations-visibility.test.ts',
  'GET /api/v1/admin/catalog/bulk-operations': 'test/integration/catalog/bulk-operations-visibility.test.ts',
  'GET /api/v1/admin/catalog/bulk-operations/:id': 'test/integration/catalog/bulk-operations-visibility.test.ts',
  'POST /api/v1/admin/catalog/bulk-operations/:id/undo': 'test/integration/catalog/bulk-operations-visibility.test.ts',
  'GET /api/v1/admin/catalog/categories': 'test/integration/catalog/visibility-aggregates.test.ts',
  'GET /api/v1/admin/catalog/attribute-sets': 'test/integration/catalog/visibility-aggregates.test.ts',
  'GET /api/v1/admin/catalog/attribute-sets/:id': 'test/integration/catalog/visibility-aggregates.test.ts',
  'DELETE /api/v1/admin/catalog/attribute-sets/:id': 'test/integration/catalog/visibility-aggregates.test.ts',
  'GET /api/v1/admin/catalog/attributes/:idOrKey/usage': 'test/integration/catalog/visibility-aggregates.test.ts',
  'GET /api/v1/admin/catalog/attributes/:idOrKey/scope-change-preview': 'test/integration/catalog/visibility-aggregates.test.ts',
};

/**
 * A body (or query) each by-id route accepts, so the request reaches the visibility guard. A
 * route not named here is asked with no body; a body route answering `400` to it is reported, so
 * the list cannot silently miss one.
 */
interface Sample {
  body?: unknown;
  query?: Record<string, string>;
  /** A body the schema accepts and the handler refuses on its own terms (`422`/`409`). */
  semantic?: unknown;
  /** Further bodies the schema accepts and the route refuses before its lookup, each compared as its own shape. */
  refusedBeforeLookup?: Readonly<Record<string, unknown>>;
}
const NIL = () => randomUUID();
const SAMPLES: Readonly<Record<string, Sample>> = {
  'PATCH /api/v1/admin/catalog/products/:id': {
    body: { name: 'Renamed by a probe' },
    semantic: { status: 'no-such-status' },
    // FR-088 — refused for a missing id before its lookup unless the guard answers first.
    refusedBeforeLookup: {
      'unclaimed extensions key': { name: 'Renamed by a probe', extensions: { nobody_here: { a: 1 } } },
      'price field': { name: 'Renamed by a probe', price: 10 },
      'price attribute value': { attributeValues: { price: 1 } },
      'content attribute value': { attributeValues: { [CONTENT_KEY]: { blocks: [] } } },
    },
  },
  'GET /api/v1/admin/catalog/products/:id': { query: { channelId: NIL(), languageCode: 'en-US' } },
  'PATCH /api/v1/admin/catalog/products/:id/scopes': { body: { channels: [] } },
  'PUT /api/v1/admin/catalog/products/:id/scoped-values': { body: { scope: {}, version: '0', changes: {} } },
  'POST /api/v1/admin/catalog/products/:id/scoped-values/copy': {
    body: { field: 'name', from: { channelId: NIL(), languageCode: 'en-US' }, toChannelIds: [NIL()], version: '0' },
  },
  'PUT /api/v1/admin/catalog/products/:id/content/:attributeKey': { body: { content: null }, semantic: { content: { languages: 7 } } },
  'PUT /api/v1/admin/catalog/products/:id/editor-preference': { body: { lastChannelId: null, lastLanguageCode: null } },
  'POST /api/v1/admin/catalog/products/:id/links': { body: { links: [{ targetProductId: NIL(), kind: 'related' }] } },
  'PUT /api/v1/admin/catalog/products/:id/links/:kind/order': { body: { linkIds: [NIL()] } },
  'POST /api/v1/admin/catalog/products/:id/grouped-items': { body: { childProductId: NIL(), quantity: 1 } },
  'POST /api/v1/admin/catalog/products/:id/bundle-slots': { body: { name: { 'en-US': 'Probe' }, maxQuantity: 1 } },
  'POST /api/v1/admin/catalog/products/:id/bundle-slots/:slotId/options': { body: { optionProductId: NIL() } },
  'POST /api/v1/admin/catalog/products/:productId/attachments': { body: { assetId: NIL(), attachmentTypeId: NIL(), name: 'Probe' } },
  'POST /api/v1/admin/catalog/products/:productId/gallery': { body: { assetId: NIL() } },
  'PUT /api/v1/admin/catalog/products/:productId/gallery/:itemId/variants': { body: { variantIds: [] } },
  'PUT /api/v1/admin/catalog/products/:productId/gallery/order': { body: { orderedGalleryItemIds: [NIL()] } },
  'POST /api/v1/admin/catalog/products/:productId/packaging-units': { body: { name: 'Probe', baseQuantity: 2 } },
  'PATCH /api/v1/admin/catalog/products/:productId/packaging-units/reorder': { body: { orderedIds: [NIL()] } },
  'POST /api/v1/admin/catalog/products/:productId/variants': {
    body: { sku: `PROBE-${Date.now()}`, variantAttributeValues: {} },
    refusedBeforeLookup: { 'price field': { sku: `PROBE-P-${Date.now()}`, variantAttributeValues: {}, price: 10 } },
  },
  'PATCH /api/v1/admin/catalog/products/:productId/variants/:variantId': {
    body: { stockLevel: 3 },
    refusedBeforeLookup: { 'price field': { stockLevel: 3, priceOverride: 10 } },
  },
};

interface MountedRoute {
  key: string;
  method: string;
  path: string;
}

interface Answer {
  status: number;
  body: unknown;
  headers: Record<string, unknown>;
}

const IGNORED_HEADERS = new Set(['date', 'x-request-id', 'request-id', 'connection', 'keep-alive']);

/**
 * The answer as compared. The ids the caller sent are replaced by placeholders: a route echoing
 * the id it was asked about tells the caller nothing it did not already know.
 */
function envelope(res: { statusCode: number; body: string; headers: Record<string, unknown> }, ids: readonly string[]): Answer {
  let text = res.body;
  for (const [i, id] of ids.entries()) text = text.split(id).join(`<id${i}>`);
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // not JSON: compared as text
  }
  if (body && typeof body === 'object' && 'error' in body) {
    const error = { ...(body as { error: Record<string, unknown> }).error };
    delete error['requestId'];
    body = { ...(body as object), error };
  }
  const headers: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(res.headers)) {
    if (IGNORED_HEADERS.has(name)) continue;
    // The length follows the echoed ids, which are not compared.
    if (name === 'content-length') continue;
    headers[name] = value;
  }
  return { status: res.statusCode, body, headers };
}

describe('catalog admin routes — a hidden product answers as a non-existent one (spec 202, T036)', () => {
  let h: BackendServerHandle;
  let fx: CatalogVisibilityFixture;
  let deletedHidden: { id: string; variantId: string };
  let mounted: MountedRoute[] = [];
  let baselineEnabled: string[] = [];
  const spySaw: string[] = [];
  const SPY_TARGETS = [
    'GET /api/v1/admin/catalog/products/:id',
    'PATCH /api/v1/admin/catalog/products/:id',
    'POST /api/v1/admin/catalog/products/:id/archive',
    'GET /api/v1/admin/catalog/products/:productId/variants',
  ];

  beforeAll(async () => {
    h = await setupBackendServer({
      configureInterceptors: (registry) => {
        registry.register({
          module: SPY_MODULE,
          id: 'visibility-spy',
          target: SPY_TARGETS,
          phase: 'pre',
          handler: async ({ params }) => {
            const p = params as Record<string, string>;
            spySaw.push(p['id'] ?? p['productId'] ?? '');
          },
        });
      },
    });
    baselineEnabled = registryCache.enabledIds();
    registryCache.__setEnabledForTesting([...baselineEnabled, SPY_MODULE]);
    fx = await setupCatalogVisibilityFixture(h);

    deletedHidden = await createSoftDeletedHiddenProduct(h);

    const content = await h.app.inject({
      method: 'POST',
      url: `${PREFIX}attributes`,
      cookies: ADMIN,
      payload: { key: CONTENT_KEY, label: { 'en-US': CONTENT_KEY }, labelDefault: CONTENT_KEY, type: 'page_builder', isSearchable: false, isFilterable: false, isVariantAxis: false },
    });
    if (content.statusCode !== 201) throw new Error(`content attribute answered ${content.statusCode}: ${content.body}`);

    const document = (await h.app.inject({ method: 'GET', url: '/api/v1/_openapi.json', cookies: ADMIN })).json() as {
      paths: Record<string, Record<string, unknown>>;
    };
    for (const [path, methods] of Object.entries(document.paths)) {
      if (!path.startsWith(PREFIX)) continue;
      const colon = path.replace(/\{([^}]+)\}/g, ':$1');
      for (const method of Object.keys(methods)) {
        if (method === 'head' || method === 'options') continue;
        mounted.push({ key: `${method.toUpperCase()} ${colon}`, method: method.toUpperCase(), path: colon });
      }
    }
    // Deleting the product is asked last, so a route that wrongly deletes it cannot hide the rest.
    const last = (r: MountedRoute) => (r.key === 'DELETE /api/v1/admin/catalog/products/:id' ? 1 : 0);
    mounted = mounted.sort((a, b) => last(a) - last(b) || a.key.localeCompare(b.key));
  }, 5 * 60_000);

  afterAll(async () => {
    registryCache.__setEnabledForTesting(baselineEnabled);
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  /** A by-id route: its first path segment after `/products/` is a parameter — the guard's own test. */
  const isById = (route: MountedRoute) => productParamOf(route.path) !== null;

  it('every mounted catalog admin route is accounted for, and every list entry is mounted', () => {
    expect(mounted.length).toBeGreaterThan(40);
    const keys = new Set(mounted.map((r) => r.key));
    const unaccounted = mounted.filter((r) => !isById(r) && !(r.key in PRODUCT_FREE) && !(r.key in COLLECTION_ROUTES));
    expect(unaccounted.map((r) => r.key), 'catalog admin routes neither by-id, product-free nor a named collection').toEqual([]);
    const stale = [...Object.keys(PRODUCT_FREE), ...Object.keys(COLLECTION_ROUTES), ...Object.keys(SAMPLES)].filter((k) => !keys.has(k));
    expect(stale, 'list entries naming no mounted route').toEqual([]);
    const both = Object.keys(PRODUCT_FREE).filter((k) => k in COLLECTION_ROUTES || isById(mounted.find((r) => r.key === k)!));
    expect(both, 'a route listed twice').toEqual([]);
    // No route that takes a product parameter can be listed away as product-free or a collection.
    const dodged = mounted.filter((r) => r.path.includes('/products/:') && !isById(r)).map((r) => r.key);
    expect(dodged, 'routes under /products/: the guard does not see as by-id').toEqual([]);
  });

  /** Fill the route's path: the product parameter with `productId`, every other one with a fresh id. */
  function urlOf(route: MountedRoute, productId: string, variantId?: string): string {
    let first = true;
    return route.path.replace(/:([A-Za-z]+)/g, (_, name: string) => {
      if (first && (name === 'id' || name === 'productId')) {
        first = false;
        return productId;
      }
      if (name === 'variantId' && variantId) return variantId;
      if (name === 'attributeKey') return 'probe_key';
      if (name === 'kind') return 'related';
      return '00000000-0000-4000-8000-0000000000aa';
    });
  }

  async function ask(
    route: MountedRoute,
    url: string,
    cookies: Record<string, string>,
    shape: { method?: string; body?: unknown; query?: Record<string, string> },
    ids: readonly string[] = [],
  ): Promise<Answer> {
    const res = await h.app.inject({
      method: (shape.method ?? route.method) as 'GET',
      url,
      cookies,
      ...(shape.query ? { query: shape.query } : {}),
      ...(shape.body !== undefined ? { payload: shape.body as never } : {}),
    });
    return envelope(res as never, ids);
  }

  const shapesOf = (route: MountedRoute) => {
    const sample = SAMPLES[route.key] ?? {};
    const withBody = route.method !== 'GET' && route.method !== 'DELETE';
    const shapes: Array<{ name: string; method?: string; body?: unknown; query?: Record<string, string> }> = [
      { name: 'valid', ...(sample.body !== undefined ? { body: sample.body } : withBody ? { body: {} } : {}), ...(sample.query ? { query: sample.query } : {}) },
      { name: 'schema-invalid query', query: { page: 'not-a-number', pageSize: '-7', channelId: 'not-a-uuid', languageCode: '%%' }, ...(withBody ? { body: sample.body ?? {} } : {}) },
    ];
    if (withBody) shapes.push({ name: 'schema-invalid body', body: [1, 'two'] });
    if (sample.semantic !== undefined) shapes.push({ name: 'semantically invalid body', body: sample.semantic });
    // FR-088 — a malformed `?extensions=` list, on every route: the detail and the update parse it.
    shapes.push({ name: 'malformed extensions list', query: { extensions: 'Not-A-Module' }, ...(withBody ? { body: sample.body ?? {} } : {}) });
    for (const [name, body] of Object.entries(sample.refusedBeforeLookup ?? {})) shapes.push({ name, body });
    if (route.method === 'GET') shapes.push({ name: 'HEAD', method: 'HEAD' });
    return shapes;
  };

  const targets = () => ({ hidden: fx.hidden, 'soft-deleted hidden': deletedHidden });

  it.each([
    ['restricted', 'hidden'],
    ['noCategory', 'hidden'],
    ['restricted', 'soft-deleted hidden'],
    ['noCategory', 'soft-deleted hidden'],
  ] as const)('%s: each by-id route answers the %s product exactly as a non-existent one, and writes nothing', async (who, which) => {
    const caller = fx[who].cookies;
    const target = targets()[which];
    const before = await productFingerprint(h, target.id);
    const differences: string[] = [];
    const neverReached: string[] = [];
    for (const route of mounted.filter(isById)) {
      for (const shape of shapesOf(route)) {
        const [absentId, absentVariant] = [randomUUID(), randomUUID()];
        const hidden = await ask(route, urlOf(route, target.id, target.variantId), caller, shape, [target.id, target.variantId]);
        const absent = await ask(route, urlOf(route, absentId, absentVariant), caller, shape, [absentId, absentVariant]);
        try {
          expect(hidden).toEqual(absent);
        } catch {
          differences.push(`${route.key} [${shape.name}] hidden=${JSON.stringify(hidden).slice(0, 300)} absent=${JSON.stringify(absent).slice(0, 300)}`);
        }
        // A schema refusal carries `details`; a handler's own 400 (a link the product does not hold) does not.
        const refusedBySchema = (absent.body as { error?: { details?: unknown } } | null)?.error?.details !== undefined;
        if (shape.name === 'valid' && absent.status === 400 && refusedBySchema && route.method !== 'GET') neverReached.push(route.key);
      }
    }
    expect(differences, 'routes whose hidden answer differs from the non-existent one').toEqual([]);
    expect(await productFingerprint(h, target.id), 'the hidden product was written').toEqual(before);
    expect(spySaw.filter((id) => id === target.id), 'a pre-interceptor saw the hidden id').toEqual([]);
    // A route whose sample never passes its schema never reaches the guard: give it a sample.
    expect(neverReached, 'by-id write routes with no valid sample').toEqual([]);
  }, 10 * 60_000);

  it('a hidden variant of a visible parent answers as a non-existent variant', async () => {
    const caller = fx.restricted.cookies;
    for (const route of mounted.filter((r) => r.path.includes(':variantId'))) {
      for (const shape of shapesOf(route)) {
        const absentVariant = randomUUID();
        const hidden = await ask(route, urlOf(route, fx.configurable.id, fx.configurable.hiddenVariant), caller, shape, [fx.configurable.hiddenVariant]);
        const absent = await ask(route, urlOf(route, fx.configurable.id, absentVariant), caller, shape, [absentVariant]);
        expect(hidden, `${route.key} [${shape.name}]`).toEqual(absent);
        // The guard answers the missing variant too: hold it to the handler's own answer.
        if (shape.name === 'valid') {
          const admin = await ask(route, urlOf(route, fx.configurable.id, absentVariant), ADMIN, shape, [absentVariant]);
          expect(absent, `${route.key}: restricted vs platform administrator`).toEqual(admin);
        }
      }
    }
  });

  /**
   * Closed for a non-UUID id too: the restricted caller gets the answer a missing id gets, whatever
   * the handler would make of the string (some answer the platform administrator `500`).
   */
  it('restricted: a non-UUID id answers as a missing id', async () => {
    const differences: string[] = [];
    for (const route of mounted.filter(isById)) {
      const shape = shapesOf(route).find((s) => s.name === 'valid')!;
      const [absentId, absentVariant] = [randomUUID(), randomUUID()];
      const odd = await ask(route, urlOf(route, 'not-a-uuid', 'not-a-uuid'), fx.restricted.cookies, shape, ['not-a-uuid']);
      const absent = await ask(route, urlOf(route, absentId, absentVariant), fx.restricted.cookies, shape, [absentId, absentVariant]);
      if (odd.status !== absent.status || JSON.stringify(odd.body) !== JSON.stringify(absent.body).split('<id1>').join('<id0>')) {
        differences.push(`${route.key} non-uuid=${JSON.stringify(odd).slice(0, 200)} missing=${JSON.stringify(absent).slice(0, 200)}`);
      }
    }
    expect(differences).toEqual([]);
  });

  /**
   * FR-088 — the guard answers a missing id for a restricted caller itself, so "hidden equals
   * missing" above compares the guard with the guard. This holds the guard's answer to the one the
   * route's handler gives the platform administrator for the same missing id.
   */
  // The nine in-handler routes are trivially equal here: the guard abstains, so both callers reach
  // the handler. Their hidden answer is held by the comparisons above.
  it("restricted: a missing id gets the handler's own answer (the platform administrator's)", async () => {
    const differences: string[] = [];
    for (const route of mounted.filter(isById)) {
      for (const shape of shapesOf(route).filter((s) => s.name === 'valid' || s.name === 'HEAD')) {
        const [absentId, absentVariant] = [randomUUID(), randomUUID()];
        const restricted = await ask(route, urlOf(route, absentId, absentVariant), fx.restricted.cookies, shape, [absentId, absentVariant]);
        const admin = await ask(route, urlOf(route, absentId, absentVariant), ADMIN, shape, [absentId, absentVariant]);
        try {
          expect(restricted).toEqual(admin);
        } catch {
          differences.push(`${route.key} [${shape.name}] restricted=${JSON.stringify(restricted).slice(0, 300)} admin=${JSON.stringify(admin).slice(0, 300)}`);
        }
      }
    }
    expect(differences).toEqual([]);
  });

  /**
   * The database also reads a UUID without hyphens or in braces: for a restricted caller every
   * other form of the hidden product's id answers exactly as a missing id.
   */
  it('restricted: the hidden product\'s id in any form other than hyphenated 8-4-4-4-12 answers as a missing id', async () => {
    const differences: string[] = [];
    const forms = {
      hyphenless: (id: string) => id.replace(/-/g, ''),
      braced: (id: string) => encodeURIComponent(`{${id}}`),
      'upper case': (id: string) => id.toUpperCase(),
    };
    for (const route of mounted.filter(isById)) {
      const shape = shapesOf(route).find((s) => s.name === 'valid')!;
      for (const [form, of] of Object.entries(forms)) {
        const absentId = randomUUID();
        // An echoed id comes back decoded: mask both spellings.
        const masks = (product: string, variant: string) => [of(product), decodeURIComponent(of(product)), of(variant), decodeURIComponent(of(variant))];
        const hidden = await ask(route, urlOf(route, of(fx.hidden.id), of(fx.hidden.variantId)), fx.restricted.cookies, shape, masks(fx.hidden.id, fx.hidden.variantId));
        const absentVariant = randomUUID();
        const absent = await ask(route, urlOf(route, of(absentId), of(absentVariant)), fx.restricted.cookies, shape, masks(absentId, absentVariant));
        try {
          expect(hidden).toEqual(absent);
        } catch {
          differences.push(`${route.key} [${form}] hidden=${JSON.stringify(hidden).slice(0, 300)} absent=${JSON.stringify(absent).slice(0, 300)}`);
        }
      }
    }
    expect(differences).toEqual([]);
  });

  it('every refused-before-lookup sample is still refused for a product the caller sees', async () => {
    for (const [key, sample] of Object.entries(SAMPLES)) {
      const route = mounted.find((r) => r.key === key)!;
      const onVariant = route.path.includes(':productId/variants');
      const url = onVariant ? urlOf(route, fx.configurable.id, fx.configurable.visibleVariant) : urlOf(route, fx.visible.id);
      for (const [name, body] of Object.entries(sample.refusedBeforeLookup ?? {})) {
        const seen = await ask(route, url, fx.restricted.cookies, { body });
        expect([400, 422], `${key} [${name}]: ${JSON.stringify(seen.body)}`).toContain(seen.status);
      }
    }
  });

  /**
   * A soft-deleted product the caller sees keeps the handler's behaviour: the guard answers it as
   * missing only on a route whose handler does (`'live'`), so wherever the restricted caller gets a
   * `404` the platform administrator gets the same one. P3 is priced (visible) and its flags stay
   * while it is deleted.
   */
  it('restricted: a soft-deleted visible product answers 404 only where the platform administrator gets it too', async () => {
    const p3 = fx.f.products.P3.id;
    const conn = h.em().getConnection();
    await conn.execute(`update "products" set "deleted_at" = now() where "id" = ?`, [p3]);
    try {
      // The control is live: a route whose handler reads a deleted row answers the caller.
      const gallery = await h.app.inject({ method: 'GET', url: `${PREFIX}products/${p3}/gallery`, cookies: fx.restricted.cookies });
      expect(gallery.statusCode, gallery.body).toBe(200);
      const differences: string[] = [];
      let compared = 0;
      for (const route of mounted.filter(isById)) {
        const shape = shapesOf(route).find((s) => s.name === 'valid')!;
        const variant = randomUUID();
        const restricted = await ask(route, urlOf(route, p3, variant), fx.restricted.cookies, shape, [p3, variant]);
        if (restricted.status !== 404) continue;
        compared += 1;
        const admin = await ask(route, urlOf(route, p3, variant), ADMIN, shape, [p3, variant]);
        const code = (a: Answer) => (a.body as { error?: { code?: string } } | null)?.error?.code;
        if (admin.status !== 404 || code(admin) !== code(restricted)) {
          differences.push(`${route.key} restricted=404 ${code(restricted)} admin=${admin.status} ${code(admin) ?? ''}`);
        }
      }
      expect(differences).toEqual([]);
      // Not vacuous: the live routes (detail, update, archive, grouped, bundle…) all answered 404.
      expect(compared, 'routes that reached the 404 comparison').toBeGreaterThanOrEqual(20);
    } finally {
      await conn.execute(`update "products" set "deleted_at" = null where "id" = ?`, [p3]);
    }
  });

  /**
   * `?extensions=<module,…>` on the detail and on the update's answer (`specs/193-admin-form-extensions/`
   * D-300.1, FR-127), FR-088's row for it: with a well-formed list a hidden product answers as a
   * missing id, and an `adminReads` loader on the product host is never handed its id. A visible
   * product's answer carries the loader's value, so the parameter is live here. A malformed list
   * and, on the update, an unclaimed `extensions` body key answer a hidden and a missing id alike
   * with `404 PRODUCT_NOT_FOUND`; a visible product still refuses them (400, 422).
   */
  it('restricted: `?extensions=` on the detail and the update answers a hidden product as a missing id; no loader sees it', async () => {
    const PROBE = 'visibility_extension_probe';
    const loaded: string[] = [];
    const registry = new EntityExtensionLoaderRegistry({
      declarations: [{ moduleId: PROBE, entity: 'catalog.Product', table: `${PROBE}_refs` }],
    });
    composeModules(
      [
        {
          id: PROBE,
          version: '1.0.0',
          registerModule: (ctx) =>
            ctx.entityExtensionLoaders([
              {
                host: 'catalog.Product',
                schema: z.object({ erpName: z.string() }),
                adminReads: true,
                load: async (ids) => {
                  loaded.push(...ids);
                  return new Map(ids.map((candidate) => [candidate, { erpName: `ERP-${candidate.slice(0, 4)}` }]));
                },
              },
            ]),
        },
      ],
      {
        container: createRootContainer(),
        eventBus: new EventBus(),
        log: { info: () => {}, warn: () => {}, error: () => {} },
        entityExtensionLoaderRegistry: registry,
      },
    );
    const probeReads = createSchemaExtensionReads({ permissionChecker: () => undefined, declarations: () => [], state: { isPresent: () => true }, loaders: registry });
    const kernel = h.container.resolve<SchemaExtensionReads>('schemaExtensionReads');
    h.container.register({ schemaExtensionReads: asValue(probeReads) });
    const caller = fx.restricted.cookies;
    const before = await productFingerprint(h, fx.hidden.id);
    try {
      // The parameter is live: a visible product's detail carries the loader's value.
      const visible = await h.app.inject({ method: 'GET', url: `${PREFIX}products/${fx.visible.id}`, query: { extensions: PROBE }, cookies: caller });
      expect(visible.statusCode, visible.body).toBe(200);
      expect((visible.json() as { data: { extensions?: unknown } }).data.extensions).toEqual({ [PROBE]: { erpName: `ERP-${fx.visible.id.slice(0, 4)}` } });
      loaded.length = 0;

      const wellFormed = { extensions: `${PROBE},another_module` };
      const malformed = { extensions: 'Not-A-Module' };
      const unclaimed = { name: 'Renamed by a probe', extensions: { nobody_here: { a: 1 } } };
      const shapes: Array<{ name: string; method: 'GET' | 'PATCH'; query: Record<string, string>; body?: unknown; visible: number }> = [
        { name: 'detail', method: 'GET', query: wellFormed, visible: 200 },
        { name: 'update', method: 'PATCH', query: wellFormed, body: { name: 'Renamed by a probe' }, visible: 200 },
        { name: 'detail, malformed list', method: 'GET', query: malformed, visible: 400 },
        { name: 'update, malformed list', method: 'PATCH', query: malformed, body: { name: 'Renamed by a probe' }, visible: 400 },
        { name: 'update, unclaimed body key', method: 'PATCH', query: {}, body: unclaimed, visible: 422 },
      ];
      for (const shape of shapes) {
        const route: MountedRoute = { key: `${shape.method} /api/v1/admin/catalog/products/:id`, method: shape.method, path: '/api/v1/admin/catalog/products/:id' };
        const query = shape.query;
        const absentId = randomUUID();
        const hidden = await ask(route, `${PREFIX}products/${fx.hidden.id}`, caller, { query, body: shape.body }, [fx.hidden.id]);
        const absent = await ask(route, `${PREFIX}products/${absentId}`, caller, { query, body: shape.body }, [absentId]);
        expect(hidden, `${shape.name}: hidden vs missing`).toEqual(absent);
        expect(hidden.status, shape.name).toBe(404);
        expect((hidden.body as { error?: { code?: string } }).error?.code, shape.name).toBe('PRODUCT_NOT_FOUND');
        // A refusal shape is still a refusal for a product the caller sees.
        if (shape.visible !== 200) {
          const seen = await ask(route, `${PREFIX}products/${fx.visible.id}`, caller, { query, body: shape.body }, [fx.visible.id]);
          expect(seen.status, `${shape.name}: visible`).toBe(shape.visible);
        }
      }
    } finally {
      h.container.register({ schemaExtensionReads: asValue(kernel) });
    }
    expect(loaded, 'an adminReads loader was handed the hidden id').not.toContain(fx.hidden.id);
    expect(await productFingerprint(h, fx.hidden.id), 'the hidden product was written').toEqual(before);
  });

  it('a visible product and the platform administrator are unchanged', async () => {
    const asRestricted = await h.app.inject({ method: 'GET', url: `${PREFIX}products/${fx.visible.id}`, cookies: fx.restricted.cookies });
    expect(asRestricted.statusCode, asRestricted.body).toBe(200);
    const asAdmin = await h.app.inject({ method: 'GET', url: `${PREFIX}products/${fx.hidden.id}`, cookies: ADMIN });
    expect(asAdmin.statusCode, asAdmin.body).toBe(200);
    const variants = await h.app.inject({ method: 'GET', url: `${PREFIX}products/${fx.hidden.id}/variants`, cookies: ADMIN });
    expect(variants.statusCode, variants.body).toBe(200);
    expect(spySaw).toContain(fx.hidden.id);
  });
});
