import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The root layout's `metadataBase` — what every route's canonical, `hreflang` alternates and
 * `og:url` paths resolve against — is the request channel's storefront origin, the one its sitemap
 * lists (`lib/seo/page-origin.ts`). The outage render reads no channel: every backend read would
 * fail, so it stays on `siteUrl()`.
 */

const requestHeaders = new Map<string, string>();
const state: { storefrontOrigin: string | null | undefined; contextReads: number } = {
  storefrontOrigin: undefined,
  contextReads: 0,
};

vi.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => requestHeaders.get(name.toLowerCase()) ?? null }),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}));
vi.mock('../../app/globals.css', () => ({}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => {
    state.contextReads += 1;
    return { locale: 'pl-PL', storefrontOrigin: state.storefrontOrigin };
  },
}));

const { generateMetadata } = await import('../../app/layout');

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');
  requestHeaders.clear();
  state.storefrontOrigin = 'http://vip.localhost:3000';
  state.contextReads = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the root layout metadataBase', () => {
  it("is the channel's storefront origin", async () => {
    expect((await generateMetadata()).metadataBase?.toString()).toBe('http://vip.localhost:3000/');
  });

  it('is siteUrl() when the channel has none, or the backend predates the member', async () => {
    state.storefrontOrigin = null;
    expect((await generateMetadata()).metadataBase?.toString()).toBe('http://localhost:3000/');
    state.storefrontOrigin = undefined;
    expect((await generateMetadata()).metadataBase?.toString()).toBe('http://localhost:3000/');
  });

  it('stays on siteUrl() in the outage render, reading no channel', async () => {
    requestHeaders.set('x-backend-unreachable', '1');
    expect((await generateMetadata()).metadataBase?.toString()).toBe('http://localhost:3000/');
    expect(state.contextReads).toBe(0);
  });
});
