import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { PR_CHANNEL_A, clearProductReviews, readRows } from '../../helpers/seed-product-reviews.js';

/**
 * `specs/215-product-reviews/` contracts/storefront-api.md §2 *A bound on write attempts* (PR B3a) —
 * the three author write routes share one bucket per customer account, 60 requests an hour, refused
 * or not. FR-016's cap counts accepted writes inside their transaction, so a refusal, which rolls the
 * transaction back, is counted only here. The shared harness boots with the limiter off; this file
 * turns it on.
 */

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const OTHER = { b2b_session: 'stub-customer-session-other-org' };
const ON_A = { 'x-sales-channel': PR_CHANNEL_A };
const NOTHING = '00000000-0000-4000-8000-0000000215f2';
const LIMIT = 60;

describe('product_reviews — the bound on author write attempts', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer({ enableRateLimit: true });
    await seedOtherTestCustomer(h.em().fork());
  }, 120_000);

  afterAll(async () => {
    if (h) await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  /** A refused attempt of each kind, in turn: a malformed create, an edit and a delete of nothing. */
  const attempt = (i: number, cookies: Record<string, string> = CUSTOMER) => {
    switch (i % 3) {
      case 0:
        return h.app.inject({ method: 'POST', url: '/api/v1/product-reviews', cookies, headers: ON_A, payload: { rating: 'x' } });
      case 1:
        return h.app.inject({ method: 'PATCH', url: `/api/v1/me/product-reviews/${NOTHING}`, cookies, headers: ON_A, payload: { rating: 1, expectedVersion: 1 } });
      default:
        return h.app.inject({ method: 'DELETE', url: `/api/v1/me/product-reviews/${NOTHING}`, cookies, headers: ON_A });
    }
  };

  it('counts refused writes on all three routes together, and refuses the 61st with 429 RATE_LIMITED', async () => {
    for (let i = 0; i < LIMIT; i += 1) {
      const res = await attempt(i);
      expect([400, 404], `attempt ${i + 1}: ${res.body}`).toContain(res.statusCode);
    }
    const refused = await attempt(LIMIT);
    expect(refused.statusCode, refused.body).toBe(429);
    expect((refused.json() as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    // Nothing was written by any of them.
    expect(await readRows(h, `select 1 from "product_review_author_writes"`)).toEqual([]);
    // Another account has a bucket of its own.
    expect((await attempt(0, OTHER)).statusCode).toBe(400);
  });

  it('does not bound the reads', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/me/product-reviews', cookies: CUSTOMER, headers: ON_A });
    expect(res.statusCode, res.body).toBe(200);
  });
});
