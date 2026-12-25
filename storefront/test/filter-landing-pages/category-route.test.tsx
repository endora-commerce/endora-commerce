import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LANDING_REQUEST_VECTORS } from '@endora-commerce/contracts/filter-landing-pages.vectors';
import { BOSCH, hrefs, html, indexEntry, resetShop, shop, status } from './harness';

/**
 * `specs/218-filter-landing-pages/` T042 (US2; FR-014 – FR-017) — the category route: a filter state
 * with a landing page of its own is one redirect there, and the listing's links lead there directly.
 */

vi.mock('../../lib/server-context', async () => ({ getServerContext: async () => (await import('./harness')).serverContext() }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => undefined }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('../../lib/api/seo-meta', () => ({ getSeoMetaOverrides: async () => null }));
vi.mock('../../lib/redirects/lazy-resolve', () => ({
  notFoundOrRedirect: async () => {
    throw new Error('404');
  },
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/navigation', () => ({
  permanentRedirect: (to: string) => {
    throw new Error(`308 ${to}`);
  },
  redirect: (to: string) => {
    throw new Error(`307 ${to}`);
  },
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/c/wiertarki',
}));
vi.mock('../../lib/api/catalog', async () => (await import('./harness')).shop);vi.mock('../../lib/api/filter-landing-pages', async () => (await import('./harness')).shop);

const route = await import('../../app/(catalog)/c/[slug]/page');

type Search = Record<string, string | string[] | undefined>;
const open = (search: Search = {}, slug = 'wiertarki') => route.default({ params: Promise.resolve({ slug }), searchParams: Promise.resolve(search) } as never);
const BRAND = 'filter[attr.brand]';
const VOLTAGE = 'filter[attr.voltage]';

/** A query string as the App Router hands it to a page. */
function searchOf(query: string): Search {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of new URLSearchParams(query)) {
    const before = out[name];
    out[name] = before === undefined ? value : [...(Array.isArray(before) ? before : [before]), value];
  }
  return out;
}

beforeEach(resetShop);

describe('the redirect of a filter state', () => {
  it('is one permanent redirect to the landing page', async () => {
    expect(await status(open({ [BRAND]: 'bosch' }))).toBe('308 /c/wiertarki/bosch');
    expect(shop.listProducts).not.toHaveBeenCalled();
  });

  it('carries every other parameter in its order', async () => {
    const search = { utm_source: 'x', sort: 'name', [BRAND]: 'bosch', limit: '48', view: 'list', cursor: 'abc', gclid: 'y', other: ['1', '2'] };
    expect(await status(open(search))).toBe('308 /c/wiertarki/bosch?utm_source=x&sort=name&limit=48&view=list&cursor=abc&gclid=y&other=1&other=2');
  });

  it.each(LANDING_REQUEST_VECTORS)('$name', async ({ query, signature }) => {
    // One page whose filters are the vector's, and one for a state that equals none.
    shop.getCategoryLandingPages.mockResolvedValue([{ ...BOSCH, signature: signature ?? 'brand=none' }]);
    const answer = await status(open(searchOf(query)));
    if (signature === null) expect(answer).toBe('200');
    else expect(answer).toMatch(/^308 \/c\/wiertarki\/bosch(\?|$)/);
  });

  it.each([
    ['another value', { [BRAND]: 'makita' }],
    ['one more value', { [BRAND]: ['bosch', 'makita'] }],
    ['another attribute as well', { [BRAND]: 'bosch', [VOLTAGE]: '18v' }],
    ['a price bound', { [BRAND]: 'bosch', maxPrice: '100' }],
    ['no filter', {}],
  ])('is not made for %s', async (_name, search) => {
    expect(await status(open(search))).toBe('200');
  });

  it('is not made where no version is served in this language, the page is inactive or the list could not be read', async () => {
    shop.getCategoryLandingPages.mockResolvedValue([]);
    expect(await status(open({ [BRAND]: 'bosch' }))).toBe('200');
  });

  it('asks nothing with the module off', async () => {
    shop.on = false;
    shop.getCategoryLandingPages.mockResolvedValue([]);
    expect(await status(open({ [BRAND]: 'bosch' }))).toBe('200');
    expect(shop.resolveCategoryKey).toHaveBeenCalledTimes(1);
  });

  it('is one hop with the category key\'s own redirect, temporary when that is', async () => {
    expect(await status(open({ [BRAND]: 'bosch', sort: 'name' }, 'stare'))).toBe('308 /c/wiertarki/bosch?sort=name');
    expect(await status(open({ [BRAND]: 'bosch' }, 'drills'))).toBe('307 /c/wiertarki/bosch');
    expect(await status(open({ [BRAND]: 'makita' }, 'stare'))).toBe('308 /c/wiertarki?filter%5Battr.brand%5D=makita');
  });

  it('is one hop with the redirect a page number asks for', async () => {
    expect(await status(open({ [BRAND]: 'bosch', page: '03' }))).toBe('308 /c/wiertarki/bosch?page=3');
    expect(await status(open({ [BRAND]: 'bosch', page: 'x' }))).toBe(await status(open({ [BRAND]: 'makita', page: 'x' })));
  });

  it.each(['//evil.example/x', '/cart', '/c/wiertarki'])('never leads to %s', async (path) => {
    shop.getCategoryLandingPages.mockResolvedValue([{ ...BOSCH, path }]);
    expect(await status(open({ [BRAND]: 'bosch' }))).toBe('200');
  });

  it('leaves a key of no category to the page', async () => {
    expect(await status(open({ [BRAND]: 'bosch' }, 'nie-ma'))).toBe('404');
  });
});

describe('the links', () => {
  it('lead from a neighbouring state straight to the landing page, keeping the order and dropping the cursor', async () => {
    const markup = html(await open({ [BRAND]: 'bosch', [VOLTAGE]: '18v', sort: 'name', cursor: 'abc' }));
    const chips = [...markup.matchAll(/<a [^>]*aria-label="Usuń filtr: ([^"]*)"[^>]*>/g)].map((match) => [match[1], hrefs(match[0])[0]]);
    expect(chips).toContainEqual(['18 V', '/c/wiertarki/bosch?sort=name']);
    expect(chips).toContainEqual(['Bosch', '/c/wiertarki?sort=name&filter%5Battr.voltage%5D=18v']);
  });

  it('lead to the filter state while a price bound is set', async () => {
    const markup = html(await open({ [BRAND]: 'bosch', [VOLTAGE]: '18v', minPrice: '5' }));
    expect(hrefs(markup)).toContain('/c/wiertarki?minPrice=5&filter%5Battr.brand%5D=bosch');
  });

  it.each(['//evil.example/x', '/cart'])('never lead to %s', async (path) => {
    shop.getCategoryLandingPages.mockResolvedValue([{ ...BOSCH, path }]);
    const chips = [...html(await open({ [BRAND]: 'bosch', [VOLTAGE]: '18v' })).matchAll(/<a [^>]*aria-label="Usuń filtr: [^"]*"[^>]*>/g)].map((match) => hrefs(match[0])[0]);
    expect(chips).toContain('/c/wiertarki?filter%5Battr.brand%5D=bosch');
    expect(chips).not.toContain(path);
  });

  it('list the first 24 landing pages in the operator\'s order as popular selections', async () => {
    shop.getCategoryLandingPages.mockResolvedValue(Array.from({ length: 30 }, (_, i) => indexEntry(i)));
    const markup = html(await open());
    const block = /<nav aria-labelledby="popular-selections".*?<\/nav>/s.exec(markup)?.[0] ?? '';
    expect(block).toContain('Popularne wybory');
    expect(hrefs(block)).toEqual(Array.from({ length: 24 }, (_, i) => `/c/wiertarki/b${i}`));
  });

  it('leave out a page that lists no product, which takes no place of another, and still redirect to it', async () => {
    const pages = Array.from({ length: 30 }, (_, i) => indexEntry(i, i < 10 ? { hasProducts: i % 2 === 0 } : {}));
    shop.getCategoryLandingPages.mockResolvedValue(pages);
    const markup = html(await open());
    const block = /<nav aria-labelledby="popular-selections".*?<\/nav>/s.exec(markup)?.[0] ?? '';
    expect(hrefs(block)).toEqual([0, 2, 4, 6, 8, ...Array.from({ length: 19 }, (_, i) => i + 10)].map((i) => `/c/wiertarki/b${i}`));

    shop.getCategoryLandingPages.mockResolvedValue([{ ...BOSCH, hasProducts: false }]);
    expect(html(await open())).not.toContain('popular-selections');
    expect(await status(open({ [BRAND]: 'bosch' }))).toBe('308 /c/wiertarki/bosch');
  });

  it('render no block without a landing page', async () => {
    shop.getCategoryLandingPages.mockResolvedValue([]);
    expect(html(await open())).not.toContain('popular-selections');
  });
});

describe('the head of a filter state', () => {
  it('is the category\'s, as before', async () => {
    const metadata = await route.generateMetadata({ params: Promise.resolve({ slug: 'wiertarki' }), searchParams: Promise.resolve({ [BRAND]: 'makita' }) } as never);
    expect(metadata.alternates?.canonical).toBe('/c/wiertarki');
    expect(metadata).not.toHaveProperty('robots');
  });
});
