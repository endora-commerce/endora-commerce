import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerFilterLandingPageStorefrontRoutes } from './routes.storefront.js';

/**
 * `specs/218-filter-landing-pages/` T021 (the half the composed server cannot reach) — a request
 * whose sales channel did not resolve gets no landing answer: `404`, and the index is not read
 * (`contracts/storefront-api.md` §2, FR-051). In the composed server the resolver middleware
 * answers an unknown or inactive channel before any route (`400 UNKNOWN_SALES_CHANNEL`), which
 * `backend/test/contract/filter_landing_pages/storefront-api.test.ts` asserts; here no resolver runs
 * at all, so the route's own guard is what answers.
 */
describe('storefront routes with no resolved channel', () => {
  it.each([
    '/api/v1/storefront/filter-landing-pages/categories/21800000-0000-4000-8000-0000000000a1',
    '/api/v1/storefront/filter-landing-pages/resolve?categoryId=21800000-0000-4000-8000-0000000000a1&slug=wiertarki',
  ])('%s answers 404 without reading the index', async (url) => {
    const app = Fastify();
    const index = { categoryLandingPages: vi.fn(), resolve: vi.fn() };
    await registerFilterLandingPageStorefrontRoutes(app, { index });
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode).toBe(404);
    expect(index.categoryLandingPages).not.toHaveBeenCalled();
    expect(index.resolve).not.toHaveBeenCalled();
    await app.close();
  });
});
