import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryKeyResolution } from '@endora-commerce/contracts';
import { StorefrontApiError } from '../../lib/api/client';

/**
 * Feature 214 (T030; `specs/214-category-url-keys/contracts/storefront-api.md` §2–§3; FR-010,
 * FR-012; review S5) — the category page resolves the key it was opened by at the request's
 * channel and language before it reads anything else, as the product page does (feature 163).
 *
 * - `kind: 'category'` is the page's answer: the category id, the Global key the listing narrows
 *   by, and the paths the backend built;
 * - `kind: 'redirect'` answers the backend's path verbatim — 308 when `permanent`, 307 otherwise —
 *   and only when it is a `/c/<one segment>` path under an optional language prefix;
 * - a 404 goes to spec 213's `notFoundOrRedirect` (a redirect rule's source, else the page's
 *   not-found); anything else is the error page;
 * - `resolveCategoryKey` names the channel and the language in the URL, so the Data Cache holds one
 *   entry per (key, channel, language) and no answer crosses into another channel or language; the
 *   segment is sent as the visitor typed it, never lower-cased (the backend's case step answers it).
 */

class RedirectSignal extends Error {
  constructor(readonly path: string) {
    super(`redirect ${path}`);
  }
}
class TemporaryRedirectSignal extends Error {
  constructor(readonly path: string) {
    super(`temporary redirect ${path}`);
  }
}
class NotFoundSignal extends Error {}

const navigation = vi.hoisted(() => ({
  permanentRedirect: vi.fn(),
  redirect: vi.fn(),
  notFound: vi.fn(),
  // The transport's stamped-channel read outside a request.
  unstable_rethrow: () => undefined,
}));
vi.mock('next/navigation', () => navigation);
// Spec 213 — a 404 asks the lazy URL redirect set first (`notFoundOrRedirect`), and the not-found
// page reads the request headers for its log; an anonymous request with no headers stamped gets
// the plain not-found without asking.
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));

const catalogApi = vi.hoisted(() => ({ resolveCategoryKey: vi.fn() }));
vi.mock('../../lib/api/catalog', () => catalogApi);

const { categoryForKey, categoryAlternateLanguages } = await import('../../app/(catalog)/c/[slug]/resolution');
const realCatalog = await vi.importActual<typeof import('../../lib/api/catalog')>('../../lib/api/catalog');

const ctx = { salesChannelCode: 'web', locale: 'pl-PL' };

const DRILLS: CategoryKeyResolution = {
  kind: 'category',
  categoryId: '11111111-1111-4111-8111-111111111111',
  key: 'wiertarki',
  globalKey: 'drills',
  paths: {
    canonical: '/pl/c/wiertarki',
    alternates: [
      { languageCode: 'pl-PL', path: '/pl/c/wiertarki' },
      { languageCode: 'en-US', path: '/en/c/drills' },
    ],
    xDefault: '/c/wiertarki',
  },
};

beforeEach(() => {
  navigation.permanentRedirect.mockReset().mockImplementation((path: string) => {
    throw new RedirectSignal(path);
  });
  navigation.redirect.mockReset().mockImplementation((path: string) => {
    throw new TemporaryRedirectSignal(path);
  });
  navigation.notFound.mockReset().mockImplementation(() => {
    throw new NotFoundSignal();
  });
  catalogApi.resolveCategoryKey.mockReset();
});

describe('categoryForKey', () => {
  it('answers the category the key names here, with its id, Global key and paths', async () => {
    catalogApi.resolveCategoryKey.mockResolvedValue(DRILLS);
    const answer = await categoryForKey('wiertarki', ctx);
    expect(answer.categoryId).toBe(DRILLS.categoryId);
    expect(answer.globalKey).toBe('drills');
    expect(answer.paths).toEqual(DRILLS.paths);
    expect(catalogApi.resolveCategoryKey).toHaveBeenCalledWith('wiertarki', ctx);
  });

  it('redirects permanently (308) to the backend\'s path, verbatim', async () => {
    catalogApi.resolveCategoryKey.mockResolvedValue({
      kind: 'redirect',
      key: 'wiertarki',
      languageCode: 'pl-PL',
      path: '/pl/c/wiertarki',
      permanent: true,
    } satisfies CategoryKeyResolution);
    await expect(categoryForKey('Wiertarki', ctx)).rejects.toEqual(new RedirectSignal('/pl/c/wiertarki'));
    expect(navigation.redirect).not.toHaveBeenCalled();
  });

  it('redirects temporarily (307) for the key of another channel language', async () => {
    catalogApi.resolveCategoryKey.mockResolvedValue({
      kind: 'redirect',
      key: 'wiertarki',
      languageCode: 'pl-PL',
      path: '/pl/c/wiertarki',
      permanent: false,
    } satisfies CategoryKeyResolution);
    await expect(categoryForKey('drills', ctx)).rejects.toEqual(new TemporaryRedirectSignal('/pl/c/wiertarki'));
    expect(navigation.permanentRedirect).not.toHaveBeenCalled();
  });

  it.each(['/c/drills', '/pl/c/wiertarki', '/en-gb/c/drills?sort=price_asc&cursor=abc', '/c/drills%20en'])(
    'accepts the category path %s, query string carried',
    async (path) => {
      catalogApi.resolveCategoryKey.mockResolvedValue({ kind: 'redirect', key: 'k', languageCode: 'pl-PL', path, permanent: true });
      await expect(categoryForKey('x', ctx)).rejects.toEqual(new RedirectSignal(path));
    },
  );

  it.each([
    [true, RedirectSignal],
    [false, TemporaryRedirectSignal],
  ] as const)('carries the request\'s filters, sort and cursor onto the redirect (permanent: %s)', async (permanent, signal) => {
    catalogApi.resolveCategoryKey.mockResolvedValue({ kind: 'redirect', key: 'wiertarki', languageCode: 'pl-PL', path: '/pl/c/wiertarki', permanent });
    const search = { sort: 'price_asc', cursor: 'abc', 'filter[color]': ['red', 'blue'], empty: undefined };
    await expect(categoryForKey('Wiertarki', ctx, search)).rejects.toEqual(
      new signal('/pl/c/wiertarki?sort=price_asc&cursor=abc&filter%5Bcolor%5D=red&filter%5Bcolor%5D=blue'),
    );
  });

  it('merges the request\'s query after one the backend\'s path already carries', async () => {
    catalogApi.resolveCategoryKey.mockResolvedValue({ kind: 'redirect', key: 'k', languageCode: 'pl-PL', path: '/pl/c/k?a=1', permanent: true });
    await expect(categoryForKey('K', ctx, { sort: 'name' })).rejects.toEqual(new RedirectSignal('/pl/c/k?a=1&sort=name'));
  });

  it('without a query the redirect is the backend\'s path alone', async () => {
    catalogApi.resolveCategoryKey.mockResolvedValue({ kind: 'redirect', key: 'k', languageCode: 'pl-PL', path: '/pl/c/k', permanent: true });
    await expect(categoryForKey('K', ctx, {})).rejects.toEqual(new RedirectSignal('/pl/c/k'));
  });

  it('checks the shape of the combined path: a query never lets it leave the category pages', async () => {
    catalogApi.resolveCategoryKey.mockResolvedValue({ kind: 'redirect', key: 'k', languageCode: 'pl-PL', path: '/pl/c/k', permanent: true });
    await expect(categoryForKey('K', ctx, { next: '//elsewhere.example\\x#y' })).rejects.toEqual(
      new RedirectSignal('/pl/c/k?next=%2F%2Felsewhere.example%5Cx%23y'),
    );
    catalogApi.resolveCategoryKey.mockResolvedValue({ kind: 'redirect', key: 'k', languageCode: 'pl-PL', path: '//elsewhere.example/c/k', permanent: true });
    await expect(categoryForKey('K', ctx, { sort: 'name' })).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it.each([
    '//elsewhere.example/c/x',
    'https://elsewhere.example/c/x',
    '/\\elsewhere.example',
    '/cart',
    'c/x',
    '/c//elsewhere.example',
    '/p/x',
    '/en/p/x',
    '//en/c/x',
    '/EN/c/x',
    '/en/c/x/y',
  ])('never redirects off the category pages: %s is not-found', async (path) => {
    catalogApi.resolveCategoryKey.mockResolvedValue({ kind: 'redirect', key: 'k', languageCode: 'pl-PL', path, permanent: true });
    await expect(categoryForKey('x', ctx)).rejects.toBeInstanceOf(NotFoundSignal);
    expect(navigation.permanentRedirect).not.toHaveBeenCalled();
    expect(navigation.redirect).not.toHaveBeenCalled();
  });

  it('answers a 404 through spec 213\'s notFoundOrRedirect — the page\'s not-found when no rule answers', async () => {
    catalogApi.resolveCategoryKey.mockRejectedValue(new StorefrontApiError(404, 'CATEGORY_NOT_FOUND', 'Category not found.'));
    await expect(categoryForKey('nothing', ctx)).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it('rethrows any other failure (the error page)', async () => {
    const failure = new StorefrontApiError(500, 'INTERNAL', 'HTTP 500');
    catalogApi.resolveCategoryKey.mockRejectedValue(failure);
    await expect(categoryForKey('drills', ctx)).rejects.toBe(failure);
    expect(navigation.notFound).not.toHaveBeenCalled();
  });
});

describe('categoryAlternateLanguages', () => {
  it('one link per channel language plus x-default, as the backend built them', () => {
    expect(categoryAlternateLanguages(DRILLS.paths)).toEqual({
      'pl-PL': '/pl/c/wiertarki',
      'en-US': '/en/c/drills',
      'x-default': '/c/wiertarki',
    });
  });

  it('none without alternates', () => {
    expect(categoryAlternateLanguages({ canonical: '/c/x', alternates: [], xDefault: '/c/x' })).toBeUndefined();
  });
});

describe('resolveCategoryKey — one cache entry per key, channel and language (review S5)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function answeringPerUrl(): Array<{ url: string; init: RequestInit & { next?: { revalidate?: number; tags?: string[] } } }> {
    const calls: Array<{ url: string; init: RequestInit & { next?: { revalidate?: number; tags?: string[] } } }> = [];
    globalThis.fetch = vi.fn(async (url: unknown, init: unknown) => {
      const u = new URL(String(url));
      calls.push({ url: String(url), init: (init ?? {}) as never });
      const channel = u.searchParams.get('channel');
      const language = u.searchParams.get('language');
      return new Response(
        JSON.stringify({
          data: {
            ...DRILLS,
            key: `${channel}:${language}`,
            paths: { canonical: `/${channel}/${language}`, alternates: [], xDefault: `/${channel}` },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;
    return calls;
  }

  it('asks …/resolve/<key>?channel=&language= and never mixes two scopes\' answers', async () => {
    const calls = answeringPerUrl();
    const scopes = [
      { salesChannelCode: 'web', locale: 'pl-PL' },
      { salesChannelCode: 'web', locale: 'en-US' },
      { salesChannelCode: 'b2b', locale: 'pl-PL' },
      { salesChannelCode: 'b2b', locale: 'en-US' },
    ];
    const answers = [];
    for (const scope of scopes) answers.push(await realCatalog.resolveCategoryKey('drills', scope));

    expect(new Set(calls.map((call) => call.url)).size).toBe(4);
    for (const [index, scope] of scopes.entries()) {
      const url = new URL(calls[index]!.url);
      expect(url.pathname).toBe('/api/v1/catalog/categories/resolve/drills');
      expect(url.searchParams.get('channel')).toBe(scope.salesChannelCode);
      expect(url.searchParams.get('language')).toBe(scope.locale);
      expect(answers[index]).toMatchObject({ key: `${scope.salesChannelCode}:${scope.locale}` });
      expect(calls[index]!.init.next).toEqual({ revalidate: 300, tags: ['catalog:categories'] });
    }
  });

  it('sends the segment as received — not lower-cased — and encoded once', async () => {
    const calls = answeringPerUrl();
    await realCatalog.resolveCategoryKey('Drills', ctx);
    await realCatalog.resolveCategoryKey('drills en', ctx);
    expect(new URL(calls[0]!.url).pathname).toBe('/api/v1/catalog/categories/resolve/Drills');
    expect(new URL(calls[1]!.url).pathname).toBe('/api/v1/catalog/categories/resolve/drills%20en');
  });

  it('names no parameter it does not have', async () => {
    const calls = answeringPerUrl();
    await realCatalog.resolveCategoryKey('drills', {});
    expect(new URL(calls[0]!.url).search).toBe('');
  });
});
