import { beforeEach, describe, expect, it, vi } from 'vitest';
import { routeSegment } from '../../lib/route-segment';

/**
 * The App Router hands a page its segment percent-encoded. A key outside ASCII — one an integration
 * wrote — is asked for as the key itself on the product and the blog routes; the category
 * routes' cases are in `category-legacy-spellings-not-emitted.test.tsx` and `landing-route.test.tsx`.
 */

class NotFoundSignal extends Error {}
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new NotFoundSignal();
  },
  permanentRedirect: vi.fn(),
  redirect: vi.fn(),
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/',
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    ctx: { locale: 'pl-PL' },
    locale: 'pl-PL',
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
    urlState: { languages: [], aliases: [], current: 'pl-PL' },
  }),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => undefined }));

const catalog = vi.hoisted(() => ({ resolveProductKey: vi.fn() }));
vi.mock('../../lib/api/catalog', async (original) => ({ ...(await original<object>()), ...catalog }));
const blog = vi.hoisted(() => ({ getBlogBySlug: vi.fn(), getBlogTagByCode: vi.fn() }));
vi.mock('../../lib/api/blog', async (original) => ({ ...(await original<object>()), ...blog }));

const { StorefrontApiError } = await import('../../lib/api/client');
const product = await import('../../app/(catalog)/p/[slug]/page');
const post = await import('../../app/blog/[[...slug]]/page');

beforeEach(() => {
  catalog.resolveProductKey.mockReset().mockRejectedValue(new StorefrontApiError(404, 'NOT_FOUND', 'x'));
  blog.getBlogBySlug.mockReset().mockResolvedValue(null);
  blog.getBlogTagByCode.mockReset().mockResolvedValue(null);
});

/** Opens a route's page and its head with the segments as the App Router gives them. */
async function open(route: { default: unknown; generateMetadata: unknown }, slug: string | string[]): Promise<void> {
  const props = () => ({ params: Promise.resolve({ slug }), searchParams: Promise.resolve({}) });
  const [page, head] = [route.default, route.generateMetadata] as ((props: unknown) => Promise<unknown>)[];
  await expect(page!(props())).rejects.toBeInstanceOf(NotFoundSignal);
  await head!(props());
}

describe('a key outside ASCII is asked for once decoded', () => {
  it('on the product page', async () => {
    await open(product, encodeURIComponent('Śruba stara'));
    expect(catalog.resolveProductKey.mock.calls.map(([key]) => key)).toEqual(['Śruba stara', 'Śruba stara']);
  });

  it('on a blog entry and a blog tag', async () => {
    await open(post, [encodeURIComponent('Żółty wpis')]);
    await open(post, ['tag', encodeURIComponent('nowości')]);
    expect(blog.getBlogBySlug.mock.calls.map(([key]) => key)).toEqual(['Żółty wpis', 'Żółty wpis']);
    expect(blog.getBlogTagByCode.mock.calls.map(([code]) => code)).toEqual(['nowości', 'nowości']);
  });
});

describe('routeSegment', () => {
  it('decodes once, and leaves the case and a malformed encoding alone', () => {
    expect(routeSegment('%C5%9Aruby_M8')).toBe('Śruby_M8');
    expect(routeSegment('%25C5')).toBe('%C5');
    expect(routeSegment('%E0%A4%A')).toBe('%E0%A4%A');
  });
});
