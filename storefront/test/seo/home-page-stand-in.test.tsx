import { beforeEach, expect, it, vi } from 'vitest';
import { StorefrontApiError } from '../../lib/api/client';

/**
 * Issue #2916 — the built-in home page stands in for the operator's own only when there is none to
 * show. When reading it failed, the page fails: a stand-in answered with 200 would be indexed as
 * the shop's home page.
 */
const getCmsPageBySlug = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api/cms', () => ({ getCmsPageBySlug }));
vi.mock('../../lib/api/homepage', () => ({ getHomepageConfig: async () => ({ cmsPageSlug: 'home' }) }));
vi.mock('../../lib/api/catalog', () => ({
  getCategoryTree: async () => [],
  listProducts: async () => ({ data: [], pagination: { limit: 4, cursor: null, hasMore: false } }),
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    ctx: { locale: 'en-US' },
    locale: 'en-US',
    modules: { isPresent: () => false, presentIds: [], absentIds: [] },
    urlState: { languages: [], aliases: [], current: '' },
  }),
}));
vi.mock('../../components/CmsPageRenderer', () => ({ CmsPageRenderer: () => null }));
vi.mock('../../components/seo/OrganizationJsonLd', () => ({ OrganizationJsonLd: () => null }));

const { default: HomePage } = await import('../../app/page');
const render = (): Promise<unknown> => Promise.resolve(HomePage({ searchParams: Promise.resolve({}) } as never));

beforeEach(() => {
  getCmsPageBySlug.mockReset();
});

it.each([
  ['a read that took too long', Object.assign(new Error('late'), { name: 'TimeoutError' })],
  ['a failing backend', new StorefrontApiError(500, 'INTERNAL', 'HTTP 500')],
])('fails on %s', async (_name, error) => {
  getCmsPageBySlug.mockRejectedValue(error);
  await expect(render()).rejects.toBe(error);
});

it('shows the built-in page when the chosen one is gone, or content pages are switched off', async () => {
  getCmsPageBySlug.mockResolvedValue(null);
  await expect(render()).resolves.toBeTruthy();
  getCmsPageBySlug.mockRejectedValue(new StorefrontApiError(503, 'MODULE_DISABLED', 'off'));
  await expect(render()).resolves.toBeTruthy();
});
