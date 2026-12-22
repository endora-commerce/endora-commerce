import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryKeyResolution } from '@endora-commerce/contracts';
import { StorefrontApiError } from '../../lib/api/client';

/**
 * Feature 214 (T053; `specs/214-category-url-keys/contracts/storefront-api.md` §4,
 * `contracts/ports-and-events.md` §6) — the order of checks on the category page: spec 213's
 * `notFoundOrRedirect` (the lazy redirect set, else the not-found page) is asked **only after** the
 * category resolve answered 404. A key the resolve serves, a 308 and a 307 never reach it — so a
 * redirect rule whose source is a live category address, or a former spelling 214 answers itself,
 * can never pre-empt 214's own answer.
 *
 * The one other path to it is a redirect whose target is no category page (a malformed backend
 * path), which is treated as a key of no category; it is pinned here so a reorder cannot hide in it.
 */

class PermanentSignal extends Error {}
class TemporarySignal extends Error {}
class NotFoundOrRedirectSignal extends Error {}

/** What happened, in order: the resolve's settlement and every exit the page can take. */
const steps: string[] = [];

const navigation = vi.hoisted(() => ({
  permanentRedirect: vi.fn(),
  redirect: vi.fn(),
  notFound: vi.fn(),
  unstable_rethrow: () => undefined,
}));
vi.mock('next/navigation', () => navigation);

const lazyResolve = vi.hoisted(() => ({ notFoundOrRedirect: vi.fn() }));
vi.mock('../../lib/redirects/lazy-resolve', () => lazyResolve);

const catalogApi = vi.hoisted(() => ({ resolveCategoryKey: vi.fn() }));
vi.mock('../../lib/api/catalog', () => catalogApi);

const { categoryForKey } = await import('../../app/(catalog)/c/[slug]/resolution');

const ctx = { salesChannelCode: 'web', locale: 'en-US' };

const SERVED: CategoryKeyResolution = {
  kind: 'category',
  categoryId: '11111111-1111-4111-8111-111111111111',
  key: 'drills',
  globalKey: 'drills',
  paths: { canonical: '/en/c/drills', alternates: [{ languageCode: 'en-US', path: '/en/c/drills' }], xDefault: '/c/drills' },
};

function resolvesTo(answer: CategoryKeyResolution): void {
  catalogApi.resolveCategoryKey.mockImplementation(async () => {
    steps.push('resolve settled');
    return answer;
  });
}

function rejectsWith(error: Error): void {
  catalogApi.resolveCategoryKey.mockImplementation(async () => {
    steps.push('resolve settled');
    throw error;
  });
}

beforeEach(() => {
  steps.length = 0;
  navigation.permanentRedirect.mockReset().mockImplementation((path: string) => {
    steps.push(`308 ${path}`);
    throw new PermanentSignal(path);
  });
  navigation.redirect.mockReset().mockImplementation((path: string) => {
    steps.push(`307 ${path}`);
    throw new TemporarySignal(path);
  });
  navigation.notFound.mockReset().mockImplementation(() => {
    steps.push('notFound');
    throw new Error('notFound() is spec 213\'s to call, never the category page\'s');
  });
  lazyResolve.notFoundOrRedirect.mockReset().mockImplementation(async () => {
    steps.push('notFoundOrRedirect');
    throw new NotFoundOrRedirectSignal();
  });
  catalogApi.resolveCategoryKey.mockReset();
});

describe('214 T053 — notFoundOrRedirect comes only after the resolve answered 404', () => {
  it('a 404 from the resolve: the resolve settles first, then notFoundOrRedirect, once', async () => {
    rejectsWith(new StorefrontApiError(404, 'CATEGORY_NOT_FOUND', 'Category not found.'));
    await expect(categoryForKey('gone', ctx)).rejects.toBeInstanceOf(NotFoundOrRedirectSignal);
    expect(steps).toEqual(['resolve settled', 'notFoundOrRedirect']);
  });

  it('a 414 from the resolve (a key over the route cap) is a key of no category: notFoundOrRedirect, once', async () => {
    rejectsWith(new StorefrontApiError(414, 'FST_ERR_URI_TOO_LONG', 'URI Too Long'));
    await expect(categoryForKey('x'.repeat(321), ctx)).rejects.toBeInstanceOf(NotFoundOrRedirectSignal);
    expect(steps).toEqual(['resolve settled', 'notFoundOrRedirect']);
  });

  it('a served key never reaches it', async () => {
    resolvesTo(SERVED);
    await expect(categoryForKey('drills', ctx)).resolves.toEqual(SERVED);
    expect(lazyResolve.notFoundOrRedirect).not.toHaveBeenCalled();
    expect(steps).toEqual(['resolve settled']);
  });

  it('a 308 (another current key, a case variant, a respelled legacy slug) never reaches it', async () => {
    resolvesTo({ kind: 'redirect', key: 'drills', languageCode: 'en-US', path: '/en/c/drills', permanent: true });
    await expect(categoryForKey('Drills', ctx)).rejects.toBeInstanceOf(PermanentSignal);
    expect(lazyResolve.notFoundOrRedirect).not.toHaveBeenCalled();
    expect(steps).toEqual(['resolve settled', '308 /en/c/drills']);
  });

  it('a 307 (the key of another channel language) never reaches it', async () => {
    resolvesTo({ kind: 'redirect', key: 'wiertarki', languageCode: 'pl-PL', path: '/pl/c/wiertarki', permanent: false });
    await expect(categoryForKey('wiertarki', ctx, { sort: 'price' })).rejects.toBeInstanceOf(TemporarySignal);
    expect(lazyResolve.notFoundOrRedirect).not.toHaveBeenCalled();
    expect(steps).toEqual(['resolve settled', '307 /pl/c/wiertarki?sort=price']);
  });

  it('any other failure of the resolve is the error page, not a redirect lookup', async () => {
    rejectsWith(new StorefrontApiError(500, 'INTERNAL', 'boom'));
    await expect(categoryForKey('drills', ctx)).rejects.toMatchObject({ status: 500 });
    rejectsWith(new TypeError('fetch failed'));
    await expect(categoryForKey('drills', ctx)).rejects.toBeInstanceOf(TypeError);
    expect(lazyResolve.notFoundOrRedirect).not.toHaveBeenCalled();
  });

  it('a redirect to no category page is a key of no category: notFoundOrRedirect, never the redirect', async () => {
    resolvesTo({ kind: 'redirect', key: 'x', languageCode: 'en-US', path: '//elsewhere.example/c/x', permanent: true });
    await expect(categoryForKey('x', ctx)).rejects.toBeInstanceOf(NotFoundOrRedirectSignal);
    expect(steps).toEqual(['resolve settled', 'notFoundOrRedirect']);
  });
});
