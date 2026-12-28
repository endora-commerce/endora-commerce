import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import {
  QUOTE_REQUEST_ADMIN_BODY_LIMIT,
  QUOTE_REQUEST_CUSTOMER_BODY_LIMIT,
} from '../../../../packages/modules/quote_requests/src/backend/request-body-limits.js';
import {
  bodyBytes,
  ordinaryQuoteRequestBodies,
} from '../../../../packages/modules/quote_requests/src/backend/request-body-limits.testing.js';

/**
 * Issue #943 — the routes that carry a quote request's lines take a body up to 4 MiB (the
 * buyer's) and 8 MiB (the operator's). One byte past it is `413 QUOTE_REQUEST_TOO_LARGE`, whose
 * sentence tells the user to shorten the notes or split the quote. An ordinary 1,000-line request
 * — 200-character notes with Polish letters, custom-field values on the operator's — is accepted,
 * and its size is pinned so the distance to the limit is on record. Every other route keeps the
 * default 1 MiB.
 */
describe('quote requests — request body limit (issue #943)', () => {
  let h: BackendServerHandle;
  const CUSTOMER = { b2b_session: 'stub-customer-session' };
  const ADMIN = { b2b_session: 'stub-admin-session' };
  const DEFINITIONS_URL = '/api/v1/admin/custom-fields/definitions';
  // Six characters, so the keys — and the body's size — are the same on every run.
  const stamp = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  const definitions: string[] = [];
  let draft: { id: string; version: number };

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const [key, valueType] of [
      [`cf_project_${stamp}`, 'text'],
      [`cf_budget_${stamp}`, 'number'],
    ] as const) {
      const res = await h.app.inject({
        method: 'POST',
        url: DEFINITIONS_URL,
        cookies: ADMIN,
        payload: {
          entityType: 'quote_request',
          key,
          label: {},
          labelDefault: key,
          valueType,
          required: false,
          audience: 'internal',
          sortOrder: 0,
          config: {},
          carryTo: [],
          options: [],
        },
      });
      expect(res.statusCode, res.body).toBe(201);
      definitions.push((res.json().data as { id: string }).id);
    }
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
    for (const id of definitions) {
      await h.app.inject({ method: 'DELETE', url: `${DEFINITIONS_URL}/${id}`, cookies: ADMIN });
    }
    await teardownBackendServer(h);
  });

  const bodies = () =>
    ordinaryQuoteRequestBodies({
      productId: SEED_PRODUCT_101_ID,
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      customFieldValues: { [`cf_project_${stamp}`]: 'Budowa hali magazynowej — etap II', [`cf_budget_${stamp}`]: 250000 },
    });

  /** `body` as JSON, padded with trailing spaces to exactly `bytes` bytes. */
  function sized(body: unknown, bytes: number): string {
    const json = JSON.stringify(body);
    const length = Buffer.byteLength(json, 'utf8');
    expect(length, 'the body fits before it is padded').toBeLessThanOrEqual(bytes);
    return json + ' '.repeat(bytes - length);
  }

  const send = (method: 'POST' | 'PATCH', url: string, cookies: Record<string, string>, payload: string) =>
    h.app.inject({
      method,
      url,
      cookies,
      headers: { 'content-type': 'application/json', 'if-match': `"${draft.version}"` },
      payload,
    });

  const routes = () =>
    [
      ['POST /api/v1/quote-requests', 'POST', '/api/v1/quote-requests', CUSTOMER, QUOTE_REQUEST_CUSTOMER_BODY_LIMIT],
      ['PATCH /api/v1/quote-requests/:id', 'PATCH', `/api/v1/quote-requests/${draft.id}`, CUSTOMER, QUOTE_REQUEST_CUSTOMER_BODY_LIMIT],
      ['POST /api/v1/admin/quote-requests', 'POST', '/api/v1/admin/quote-requests', ADMIN, QUOTE_REQUEST_ADMIN_BODY_LIMIT],
      ['PATCH /api/v1/admin/quote-requests/:id', 'PATCH', `/api/v1/admin/quote-requests/${draft.id}`, ADMIN, QUOTE_REQUEST_ADMIN_BODY_LIMIT],
    ] as const;

  it('the limits are 4 MiB on the buyer\'s routes and 8 MiB on the operator\'s', () => {
    expect(QUOTE_REQUEST_CUSTOMER_BODY_LIMIT).toBe(4 * 1024 * 1024);
    expect(QUOTE_REQUEST_ADMIN_BODY_LIMIT).toBe(8 * 1024 * 1024);
  });

  it('one byte past the limit is 413 QUOTE_REQUEST_TOO_LARGE, in the reader\'s language', async () => {
    for (const [name, method, url, cookies, limit] of routes()) {
      const res = await send(method, url, cookies, sized({ items: [] }, limit + 1));
      expect(res.statusCode, `${name}: ${res.body.slice(0, 300)}`).toBe(413);
      const envelope = res.json() as { error: { code: string; message: string } };
      expect(envelope.error.code, name).toBe(ERROR_CODES.QUOTE_REQUEST_TOO_LARGE);
      expect(envelope.error.message, name).toMatch(/notes/i);
    }
    const polish = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      cookies: CUSTOMER,
      headers: { 'content-type': 'application/json', 'accept-language': 'pl' },
      payload: sized({ items: [] }, QUOTE_REQUEST_CUSTOMER_BODY_LIMIT + 1),
    });
    expect(polish.statusCode).toBe(413);
    expect((polish.json() as { error: { message: string } }).error.message).toMatch(/uwag/i);
  }, 120_000);

  it('a body exactly at the limit is not refused 413', async () => {
    for (const [name, method, url, cookies, limit] of routes()) {
      const res = await send(method, url, cookies, sized({ items: [] }, limit));
      expect(res.statusCode, `${name}: ${res.body.slice(0, 300)}`).not.toBe(413);
    }
  }, 120_000);

  it('accepts an ordinary 1,000-line request on both sides, far below the limit', async () => {
    const { customer, operator } = bodies();
    // Recorded for the pull request: the buyer's 326,168 bytes, the operator's 326,389.
    expect(bodyBytes(customer)).toBe(326_168);
    expect(bodyBytes(operator)).toBe(326_389);

    const created = await h.app.inject({ method: 'POST', url: '/api/v1/quote-requests', cookies: CUSTOMER, payload: customer });
    expect(created.statusCode, created.body.slice(0, 300)).toBe(201);
    expect((created.json() as { data: { items: unknown[] } }).data.items).toHaveLength(1000);

    const onBehalf = await h.app.inject({ method: 'POST', url: '/api/v1/admin/quote-requests', cookies: ADMIN, payload: operator });
    expect(onBehalf.statusCode, onBehalf.body.slice(0, 300)).toBe(201);
    const rfq = (onBehalf.json() as { data: { items: unknown[]; customFieldValues: Record<string, unknown> } }).data;
    expect(rfq.items).toHaveLength(1000);
    expect(rfq.customFieldValues).toEqual(operator['customFieldValues']);
  }, 120_000);

  it('another quote request write keeps the default limit, refused as before', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${draft.id}/accept-revision`,
      cookies: CUSTOMER,
      headers: { 'content-type': 'application/json' },
      payload: sized({ expectedRevisionNumber: 0 }, 1024 * 1024 + 1),
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(413);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
  });
});
