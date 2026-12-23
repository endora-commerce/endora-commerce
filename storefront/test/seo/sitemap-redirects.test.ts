import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelUrlLanguage } from '@endora-commerce/contracts';
import {
  buildRedirectMap,
  type CompiledRedirectMap,
  type RedirectRuleDescriptor,
} from '@endora-commerce/contracts/url-redirect-matcher';
import { StorefrontApiError } from '../../lib/api/client';

/**
 * `specs/213-url-redirects/` T060 — the storefront's own sitemap never lists an address a URL
 * redirect rule served to everyone would redirect (FR-038, research R-11).
 *
 * It filters every URL it emits — static routes, products, categories, CMS pages and blog — through
 * the channel's **public** map with the published matcher, reading each address as the middleware
 * parses it. The map is fetched once per generation and let go: nothing of it stays in the render
 * runtime between two generations (review item 13). With no map — URL redirects switched off, or the
 * backend not answering — the output is what it was. A live page that is a lazy rule's source is
 * listed (ruling R2): the public map never holds that rule, and the sitemap asks nothing else.
 */

const MAP_PATH = '/api/v1/storefront/url-redirects/map';
const ORIGIN = 'https://shop.example.com';

const LANGUAGES: ChannelUrlLanguage[] = [
  { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
  { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
];

let seq = 0;
function rule(source: string, overrides: Partial<RedirectRuleDescriptor> = {}): RedirectRuleDescriptor {
  seq += 1;
  return {
    id: `rule-${seq}`,
    scope: 'channel',
    matchType: 'exact',
    sourcePath: source,
    sourceQuery: [],
    languageCode: null,
    status: 301,
    queryHandling: 'ignore',
    keepRemainder: false,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString(),
    target: { kind: 'path', path: '/elsewhere' },
    ...overrides,
  };
}

const header = { channelId: 'channel-1', revision: 1, caseSensitive: false, notFoundLog: false, allowedHosts: [], languages: ['pl-PL', 'en-US'] };

/** The fixture channel's public map. `/pl/c/narzedzia` is a lazy rule's source: it is not here. */
const PUBLIC_MAP: CompiledRedirectMap = buildRedirectMap(header, [
  // A language rule on the product's Polish key: `/pl/p/wiertarka` only.
  rule('/p/wiertarka', { languageCode: 'pl-PL' }),
  // A raw rule on the English category address.
  rule('/en/c/narzedzia'),
  // A language rule on the CMS page's English slug (served from the backend's alternates).
  rule('/about-us', { languageCode: 'en-US' }),
  // A language pattern on the Polish garden category.
  rule('/c/ogr*', { languageCode: 'pl-PL', matchType: 'pattern' }),
  // A raw prefix on the English garden category.
  rule('/en/c/ogrod', { matchType: 'prefix' }),
  // A static route.
  rule('/pl/kontakt'),
  // A blog post.
  rule('/en/blog/old-post'),
]);

const state: { map: CompiledRedirectMap | Error; channel: string | undefined } = { map: PUBLIC_MAP, channel: 'web' };
const apiGet = vi.fn(async (path: string) => {
  if (path !== MAP_PATH) throw new Error(`the sitemap asked for ${path}`);
  if (state.map instanceof Error) throw state.map;
  return { data: state.map };
});

vi.mock('../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api/client')>()),
  apiGet: (path: string) => apiGet(path),
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    ctx: { locale: 'pl-PL', salesChannelCode: state.channel },
    anonymousAccess: true,
    urlState: { languages: LANGUAGES, aliases: [], current: 'pl-PL' },
  }),
}));
vi.mock('../../lib/api/catalog', () => ({
  listProducts: async (_query: unknown, ctx: { locale?: string }) => ({
    data: [{ slug: ctx.locale === 'en-US' ? 'drill' : 'wiertarka' }],
    pagination: { cursor: null, hasMore: false, limit: 100 },
  }),
  // Feature 214 — the sitemap lists a category at its effective key here, `urlKey`.
  getCategoryTree: async () => [
    { slug: 'narzedzia', urlKey: 'narzedzia', children: [] },
    { slug: 'ogrod', urlKey: 'ogrod', children: [] },
  ],
}));
vi.mock('../../lib/api/blog', () => ({
  getBlogIndex: async () => ({ urlPrefix: 'blog', topLevelCategories: [], latestPosts: [{ slug: 'old-post' }, { slug: 'new-post' }] }),
}));
vi.mock('../../lib/api/cms', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api/cms')>()),
  getCmsPageIndex: async () => ({
    pages: [
      {
        slug: 'o-nas',
        path: 'o-nas',
        updatedAt: '2026-10-29T00:00:00.000Z',
        url: '/pl/o-nas',
        alternates: [
          { language: 'pl-PL', url: '/pl/o-nas' },
          { language: 'en-US', url: '/en/about-us' },
        ],
      },
    ],
  }),
}));
vi.mock('../../lib/api/homepage', () => ({ getHomepageConfig: async () => ({ cmsPageSlug: null }) }));

vi.stubEnv('NEXT_PUBLIC_SITE_URL', ORIGIN);
const { default: sitemap } = await import('../../app/sitemap');

async function urls(): Promise<string[]> {
  return (await sitemap()).map((entry) => entry.url.replace(ORIGIN, '')).sort();
}

const EVERY_URL = [
  '/en',
  '/en/about-us',
  '/en/blog',
  '/en/blog/new-post',
  '/en/blog/old-post',
  '/en/c/narzedzia',
  '/en/c/ogrod',
  '/en/catalog',
  '/en/kontakt',
  '/en/p/drill',
  '/en/search',
  '/pl',
  '/pl/blog',
  '/pl/blog/new-post',
  '/pl/blog/old-post',
  '/pl/c/narzedzia',
  '/pl/c/ogrod',
  '/pl/catalog',
  '/pl/kontakt',
  '/pl/o-nas',
  '/pl/p/wiertarka',
  '/pl/search',
];

const REDIRECTED = ['/pl/p/wiertarka', '/en/c/narzedzia', '/en/about-us', '/pl/c/ogrod', '/en/c/ogrod', '/pl/kontakt', '/en/blog/old-post'];

const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

beforeEach(() => {
  state.map = PUBLIC_MAP;
  state.channel = 'web';
  apiGet.mockClear();
  warn.mockClear();
});

describe('the storefront sitemap with URL redirects (213 T060)', () => {
  it('drops every URL the public map redirects — product, category, CMS page, blog, static route, pattern, prefix — per language', async () => {
    expect(await urls()).toEqual(EVERY_URL.filter((url) => !REDIRECTED.includes(url)));
  });

  it('lists a live page that is a lazy rule\'s source, and asks the backend for nothing but the public map (ruling R2)', async () => {
    const list = await urls();
    expect(list).toContain('/pl/c/narzedzia');
    expect(apiGet.mock.calls.map(([path]) => path)).toEqual([MAP_PATH]);
  });

  it('fetches the map once per generation and keeps no copy between generations', async () => {
    await urls();
    expect(apiGet).toHaveBeenCalledTimes(1);
    // The map changes between two generations: the second follows it.
    state.map = buildRedirectMap({ ...header, revision: 2 }, [rule('/pl/c/narzedzia')]);
    const second = await urls();
    expect(apiGet).toHaveBeenCalledTimes(2);
    expect(second).toEqual(EVERY_URL.filter((url) => url !== '/pl/c/narzedzia'));
  });

  it('lists every URL when URL redirects is switched off (MODULE_DISABLED)', async () => {
    state.map = new StorefrontApiError(503, 'MODULE_DISABLED', 'URL redirects is switched off');
    expect(await urls()).toEqual(EVERY_URL);
  });

  it('lists every URL when the map cannot be read — a short or failed answer is not a 500', async () => {
    state.map = new Error('fetch failed');
    expect(await urls()).toEqual(EVERY_URL);
    state.map = { formatVersion: 2 } as unknown as CompiledRedirectMap;
    expect(await urls()).toEqual(EVERY_URL);
  });

  it('lists every URL for an empty map (module on, no rules)', async () => {
    state.map = buildRedirectMap(header, []);
    expect(await urls()).toEqual(EVERY_URL);
  });

  it('warns once, naming the sales channel, when the map cannot be read — and still lists every URL', async () => {
    for (const failure of [
      new Error('fetch failed'),
      new StorefrontApiError(502, 'INTERNAL', 'HTTP 502'),
      new StorefrontApiError(503, 'INTERNAL', 'HTTP 503'),
      { formatVersion: 2 } as unknown as CompiledRedirectMap,
      { formatVersion: 1, channelId: 'channel-1' } as unknown as CompiledRedirectMap,
    ]) {
      warn.mockClear();
      state.map = failure;
      expect(await urls()).toEqual(EVERY_URL);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('sales channel "web"');
    }
  });

  it('names the default sales channel when the request named none', async () => {
    state.channel = undefined;
    state.map = new Error('fetch failed');
    expect(await urls()).toEqual(EVERY_URL);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('the default sales channel');
  });

  it('does not warn when the map was read, nor when URL redirects is switched off', async () => {
    await urls();
    state.map = buildRedirectMap(header, []);
    await urls();
    state.map = new StorefrontApiError(503, 'MODULE_DISABLED', 'URL redirects is switched off');
    await urls();
    expect(warn).not.toHaveBeenCalled();
  });
});
