import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModulePresenceSet } from '../../lib/api/module-presence';

/**
 * `specs/218-filter-landing-pages/` T040 (`contracts/storefront-api.md` §2 – §5) — the two reads:
 * what they ask, what they are cached under, and what a failure is worth to each. The category's
 * list may never fail a page; the resolve decides whether an address exists, so only an answer the
 * backend gave makes it "not found".
 */

const client = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('../../lib/api/client', async (original) => ({ ...(await original<object>()), apiGet: client.apiGet }));

const { StorefrontApiError } = await import('../../lib/api/client');
const { getCategoryLandingPages, resolveLandingPage } = await import('../../lib/api/filter-landing-pages');

const CATEGORY = '11111111-1111-4111-8111-111111111111';
const ctx = { salesChannelCode: 'retail', locale: 'pl-PL' };
const on = { isPresent: (id: string) => id === 'filter_landing_pages' } as unknown as ModulePresenceSet;
const off = { isPresent: () => false } as unknown as ModulePresenceSet;
const CACHE = { revalidate: 300, tags: ['filter-landing-pages', `filter-landing-pages:category:${CATEGORY}`, 'catalog:categories'] };

beforeEach(() => {
  client.apiGet.mockReset();
});

describe('getCategoryLandingPages', () => {
  it('asks per channel and language, under the tags every change drops', async () => {
    const pages = [{ id: 'a', signature: 'brand=bosch', path: '/c/wiertarki/bosch', heading: 'Wiertarki Bosch', position: 0 }];
    client.apiGet.mockResolvedValue({ data: { categoryId: CATEGORY, languageCode: 'pl-PL', landingPages: pages } });
    expect(await getCategoryLandingPages(CATEGORY, ctx, on)).toEqual(pages);
    expect(client.apiGet.mock.calls).toEqual([
      [`/api/v1/storefront/filter-landing-pages/categories/${CATEGORY}?channel=retail&language=pl-PL`, ctx, CACHE],
    ]);
  });

  it('asks nothing with the module off', async () => {
    expect(await getCategoryLandingPages(CATEGORY, ctx, off)).toEqual([]);
    expect(client.apiGet).not.toHaveBeenCalled();
  });

  it.each([
    ['the module switched off since', new StorefrontApiError(503, 'MODULE_DISABLED', 'off')],
    ['a backend that did not answer', new TypeError('fetch failed')],
    ['a server error', new StorefrontApiError(500, 'INTERNAL_ERROR', 'x')],
  ])('is empty for %s', async (_name, error) => {
    client.apiGet.mockRejectedValue(error);
    expect(await getCategoryLandingPages(CATEGORY, ctx, on)).toEqual([]);
  });

  it('is empty for a malformed answer', async () => {
    client.apiGet.mockResolvedValue({ data: null });
    expect(await getCategoryLandingPages(CATEGORY, ctx, on)).toEqual([]);
  });
});

describe('resolveLandingPage', () => {
  it('sends the segment as the visitor sent it', async () => {
    client.apiGet.mockResolvedValue({ data: { kind: 'redirect', path: '/c/wiertarki/bosch', permanent: true } });
    expect(await resolveLandingPage(CATEGORY, 'BO%53CH', ctx, on)).toEqual({ kind: 'redirect', path: '/c/wiertarki/bosch', permanent: true });
    expect(client.apiGet.mock.calls).toEqual([
      [`/api/v1/storefront/filter-landing-pages/resolve?channel=retail&language=pl-PL&categoryId=${CATEGORY}&slug=BO%2553CH`, ctx, CACHE],
    ]);
  });

  it('asks nothing with the module off', async () => {
    expect(await resolveLandingPage(CATEGORY, 'bosch', ctx, off)).toBeNull();
    expect(client.apiGet).not.toHaveBeenCalled();
  });

  it.each([
    [404, 'FILTER_LANDING_PAGE_NOT_FOUND'],
    [414, 'URI_TOO_LONG'],
    [503, 'MODULE_DISABLED'],
  ])('is no page for %i %s', async (status, code) => {
    client.apiGet.mockRejectedValue(new StorefrontApiError(status, code, 'x'));
    expect(await resolveLandingPage(CATEGORY, 'bosch', ctx, on)).toBeNull();
  });

  it.each([
    ['no answer', new TypeError('fetch failed')],
    ['a backend that is starting', new StorefrontApiError(503, 'SERVICE_UNAVAILABLE', 'x')],
    ['a server error', new StorefrontApiError(500, 'INTERNAL_ERROR', 'x')],
  ])('throws for %s, which says nothing about the address', async (_name, error) => {
    client.apiGet.mockRejectedValue(error);
    await expect(resolveLandingPage(CATEGORY, 'bosch', ctx, on)).rejects.toBe(error);
  });
});
