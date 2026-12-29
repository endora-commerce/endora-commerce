import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * T224 — `GET /api/v1/_openapi.json` returns a populated OpenAPI 3.1
 * document referencing the routes from every wired module.
 *
 * The Phase 2 OpenAPI integration test (test/integration/http/openapi.test.ts)
 * covers shape + meta. This contract test asserts coverage: every module's
 * canonical entry point is represented.
 */

interface Operation {
  parameters?: { name: string; in: string }[];
  requestBody?: { required: boolean; content: { 'application/json': { schema: Record<string, unknown> } } };
  'x-request-described'?: false;
}

interface OpenApi {
  openapi: string;
  paths: Record<string, Record<string, Operation>>;
}

const REQUIRED_PATHS = [
  '/api/v1/catalog/products',
  '/api/v1/catalog/products/{idOrSlug}',
  '/api/v1/quote-requests',
  '/api/v1/orders',
  '/api/v1/cart',
  '/api/v1/me/credit-limit',
  '/api/v1/admin/api-keys',
  '/api/v1/admin/webhooks',
];

describe('GET /api/v1/_openapi.json — module coverage', () => {
  let h: BackendServerHandle;
  let doc: OpenApi;

  beforeAll(async () => {
    h = await setupBackendServer();
    // The document is served to an administrator holding
    // `platform.api_description.read`; the platform administrator's wildcard
    // role holds it (`api-description-access.test.ts` covers who else may).
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/_openapi.json',
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(res.statusCode).toBe(200);
    doc = res.json() as OpenApi;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('reports OpenAPI 3.1', () => {
    expect(doc.openapi).toMatch(/^3\.1/);
  });

  it('includes the canonical route for every wired module', () => {
    const present = Object.keys(doc.paths);
    for (const required of REQUIRED_PATHS) {
      const matched = present.some(
        (p) => p === required || p.startsWith(required.replace(/\{[^}]+\}/g, '')),
      );
      expect(matched, `expected ${required} (or a prefix) in OpenAPI paths`).toBe(true);
    }
  });

  // Issue #3432 — an ERP is connected from this document.
  it('says what every route of the external API accepts', () => {
    const external = Object.entries(doc.paths).filter(([path]) => path.startsWith('/api/v1/external/'));
    const operations = external.flatMap(([path, item]) =>
      Object.entries(item).map(([method, operation]) => ({ route: `${method.toUpperCase()} ${path}`, operation })),
    );
    expect(operations.length).toBeGreaterThan(8);
    expect(operations.filter(({ operation }) => operation['x-request-described'] === false).map(({ route }) => route)).toEqual([]);
    expect(
      operations.filter(({ route, operation }) => /^(POST|PUT|PATCH)/.test(route) && !operation.requestBody).map(({ route }) => route),
    ).toEqual([]);
  });

  it('publishes the order an ERP places and the parameters of the product list', () => {
    expect(doc.paths['/api/v1/external/orders']!['post']!.requestBody).toMatchObject({
      required: true,
      content: { 'application/json': { schema: { type: 'object', properties: { lines: { type: 'array' } } } } },
    });
    expect(doc.paths['/api/v1/external/catalog/products']!['get']!.parameters!.map(({ name }) => name)).toEqual([
      'limit',
      'cursor',
      'changedSince',
      'categorySlug',
      'q',
    ]);
  });

  it('writes no default and no example of a schema out', () => {
    const found: string[] = [];
    const visit = (node: unknown, at: string): void => {
      if (typeof node !== 'object' || node === null) return;
      // A property may be called `default`; the keyword stands beside a type and is no schema itself.
      for (const [key, value] of Object.entries(node)) {
        if ((key === 'default' || key === 'examples') && !at.endsWith('.properties')) found.push(`${at}.${key}`);
        visit(value, `${at}.${key}`);
      }
    };
    visit(doc.paths, '');
    expect(found).toEqual([]);
  });
});
