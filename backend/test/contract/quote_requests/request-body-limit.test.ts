import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import {
  QUOTE_REQUEST_ADMIN_BODY_LIMIT,
  QUOTE_REQUEST_CUSTOMER_BODY_LIMIT,
} from '../../../../packages/modules/quote_requests/src/backend/request-body-limits.js';
import { largestValidQuoteRequestBodies } from '../../../../packages/modules/quote_requests/src/backend/request-body-limits.testing.js';

/**
 * Issue #943 — a quote request holds up to 1,000 lines, so its four write routes take a body past
 * the server's default 1 MiB: up to the largest valid body (`request-body-limits.ts`). That body,
 * padded with whitespace to exactly the limit, is never refused `413`; it may be refused for other
 * reasons (its products do not exist). One byte more is `413`. The other routes keep the default.
 */
describe('quote requests — request body limit (issue #943)', () => {
  let h: BackendServerHandle;
  const CUSTOMER = { b2b_session: 'stub-customer-session' };
  const ADMIN = { b2b_session: 'stub-admin-session' };
  const bodies = largestValidQuoteRequestBodies();
  let draft: { id: string; version: number };

  beforeAll(async () => {
    h = await setupBackendServer();
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      cookies: CUSTOMER,
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    draft = (res.json() as { data: { id: string; version: number } }).data;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** `body` as JSON, padded with trailing spaces to exactly `bytes` bytes. */
  function sized(body: unknown, bytes: number): string {
    const json = JSON.stringify(body);
    const length = Buffer.byteLength(json, 'utf8');
    expect(length, 'the body fits before it is padded').toBeLessThanOrEqual(bytes);
    return json + ' '.repeat(bytes - length);
  }

  const routes = () =>
    [
      ['POST /api/v1/quote-requests', 'POST', '/api/v1/quote-requests', CUSTOMER, bodies.customerCreate, QUOTE_REQUEST_CUSTOMER_BODY_LIMIT],
      ['PATCH /api/v1/quote-requests/:id', 'PATCH', `/api/v1/quote-requests/${draft.id}`, CUSTOMER, bodies.customerPatch, QUOTE_REQUEST_CUSTOMER_BODY_LIMIT],
      ['POST /api/v1/admin/quote-requests', 'POST', '/api/v1/admin/quote-requests', ADMIN, bodies.adminCreate, QUOTE_REQUEST_ADMIN_BODY_LIMIT],
      ['PATCH /api/v1/admin/quote-requests/:id', 'PATCH', `/api/v1/admin/quote-requests/${draft.id}`, ADMIN, bodies.adminPatch, QUOTE_REQUEST_ADMIN_BODY_LIMIT],
    ] as const;

  const send = (method: 'POST' | 'PATCH', url: string, cookies: Record<string, string>, payload: string) =>
    h.app.inject({
      method,
      url,
      cookies,
      headers: { 'content-type': 'application/json', 'if-match': `"${draft.version}"` },
      payload,
    });

  it('the largest valid body, padded to the limit, is not refused 413', async () => {
    for (const [name, method, url, cookies, body, limit] of routes()) {
      expect(limit, name).toBeGreaterThan(1024 * 1024);
      const res = await send(method, url, cookies, sized(body, limit));
      expect(res.statusCode, `${name}: ${res.body.slice(0, 300)}`).not.toBe(413);
    }
  }, 120_000);

  it('one byte past the limit is refused 413', async () => {
    for (const [name, method, url, cookies, body, limit] of routes()) {
      const res = await send(method, url, cookies, sized(body, limit + 1));
      expect(res.statusCode, `${name}: ${res.body.slice(0, 300)}`).toBe(413);
    }
  }, 120_000);

  it('another quote request write keeps the default limit', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${draft.id}/accept-revision`,
      cookies: CUSTOMER,
      headers: { 'content-type': 'application/json' },
      payload: sized({ expectedRevisionNumber: 0 }, 1024 * 1024 + 1),
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(413);
  });
});
