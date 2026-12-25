import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The origin a page declares its addresses on: canonical, `hreflang` alternates and `og:url`
 * through `metadataBase`, and the absolute URLs of its structured data.
 *
 * It is the request channel's `storefrontOrigin` — `sales_channels.storefront_url`, else
 * `STOREFRONT_BASE_URL`, the origin the channel's sitemap lists — read through the channel identity
 * every page already reads (`getServerContext`). When the channel has none, cannot be read, or the
 * backend predates the member, it is `siteUrl()`, the build-time origin, as before. The request's
 * own `Host` decides nothing: a visitor can choose it.
 */

const state: {
  channel: Record<string, unknown> | null;
  seoPresent: boolean;
  host: string;
} = { channel: null, seoPresent: true, host: 'localhost:3000' };

const CHANNEL = {
  code: 'vip',
  anonymousAccess: true,
  defaultLanguage: 'pl-PL',
  languages: ['pl-PL'],
  prefixDefaultLanguage: true,
  urlLanguages: [{ languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true }],
  urlLanguageAliases: [],
};

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => {
    const h = new Headers();
    h.set('host', state.host);
    h.set('x-forwarded-host', state.host);
    h.set('x-sales-channel', 'vip');
    return h;
  }),
  cookies: vi.fn(async () => ({ get: () => undefined, set: vi.fn() })),
}));
vi.mock('../../lib/api/i18n', () => ({
  getI18nConfig: vi.fn(async () => ({
    defaultLanguageCode: 'pl-PL',
    languages: [{ code: 'pl-PL', isActive: true }],
  })),
}));
vi.mock('../../lib/api/module-presence', () => ({
  getModulePresence: vi.fn(async () => ({ isPresent: (id: string) => id !== 'seo' || state.seoPresent })),
}));
vi.mock('../../lib/api/sales-channel', () => ({
  getPublicSalesChannel: vi.fn(async () => state.channel),
}));
vi.mock('../../lib/api/brand', () => ({
  getBrandTokens: vi.fn(async () => null),
}));

const { pageOrigin, pageAbsoluteUrl } = await import('../../lib/seo/page-origin');

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');
  state.channel = { ...CHANNEL, storefrontOrigin: 'http://vip.localhost:3000' };
  state.seoPresent = true;
  state.host = 'localhost:3000';
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('pageOrigin', () => {
  it("is the channel's storefront origin, over NEXT_PUBLIC_SITE_URL", async () => {
    expect((await pageOrigin()).toString()).toBe('http://vip.localhost:3000/');
    expect(await pageAbsoluteUrl('/pl/p/demo-drills-x')).toBe('http://vip.localhost:3000/pl/p/demo-drills-x');
  });

  it('is siteUrl() when the channel has no storefront origin', async () => {
    state.channel = { ...CHANNEL, storefrontOrigin: null };
    expect((await pageOrigin()).toString()).toBe('http://localhost:3000/');
  });

  it('is siteUrl() on a backend whose channel answer has no storefrontOrigin member at all', async () => {
    state.channel = { ...CHANNEL };
    expect('storefrontOrigin' in state.channel).toBe(false);
    expect((await pageOrigin()).toString()).toBe('http://localhost:3000/');
    expect(await pageAbsoluteUrl('/catalog')).toBe('http://localhost:3000/catalog');
  });

  it('is siteUrl() when the channel cannot be read', async () => {
    state.channel = null;
    expect((await pageOrigin()).toString()).toBe('http://localhost:3000/');
  });

  it.each([
    ['a path', 'http://vip.localhost:3000/pl'],
    ['credentials', 'https://user:pw@vip.example.com'],
    ['another scheme', 'ftp://vip.example.com'],
    ['not a URL', 'vip.example.com'],
  ])('is siteUrl() for a served value that is not an origin (%s): never a broken canonical', async (_case, storefrontOrigin) => {
    state.channel = { ...CHANNEL, storefrontOrigin };
    expect((await pageOrigin()).toString()).toBe('http://localhost:3000/');
  });

  it('takes nothing from the request Host', async () => {
    state.host = 'evil.test';
    expect((await pageOrigin()).toString()).toBe('http://vip.localhost:3000/');
    state.channel = { ...CHANNEL, storefrontOrigin: null };
    expect((await pageOrigin()).toString()).toBe('http://localhost:3000/');
  });

  it('is the same with seo switched off: the origin is the channel identity, not an seo answer', async () => {
    const on = (await pageOrigin()).toString();
    state.seoPresent = false;
    expect((await pageOrigin()).toString()).toBe(on);
    expect(on).toBe('http://vip.localhost:3000/');
  });
});
