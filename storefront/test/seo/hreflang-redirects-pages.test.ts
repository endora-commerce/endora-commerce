import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompiledRedirectMap } from '@endora-commerce/contracts/url-redirect-matcher';
import { vectorMap, vectorRule } from '@endora-commerce/contracts/url-redirect-matcher.vectors';
import type { UrlLanguageState } from '../../lib/i18n/locale-path';

/**
 * Issue #3041 — the process path: a page's alternates are filtered with this runtime's copy of the
 * channel's public map, read for the request's sales channel. Held through `localizedAlternates`,
 * which the home page, the contact page and the catalogue use; the other pages pass their own
 * alternates through the same function (`hreflang-redirects-wiring.test.ts`).
 */

const server: { urlState: UrlLanguageState; channel: string | undefined; map: CompiledRedirectMap | null } = {
  urlState: { languages: [], aliases: [], current: 'pl-PL' },
  channel: 'b2b',
  map: null,
};
const reads: (string | undefined)[] = [];

vi.mock('../../lib/server-context', () => ({
  getServerContext: vi.fn(async () => ({ urlState: server.urlState, ctx: { salesChannelCode: server.channel } })),
}));
vi.mock('../../lib/redirects/redirect-map', () => ({
  createRedirectMapReader: () => ({
    read: async (channelCode: string | undefined) => {
      reads.push(channelCode);
      return server.map;
    },
    size: () => 0,
  }),
}));

const { localizedAlternates } = await import('../../lib/i18n/navigation');
const { withoutRedirectedAlternates } = await import('../../lib/seo/hreflang-redirects');

beforeEach(() => {
  reads.length = 0;
  server.channel = 'b2b';
  server.map = null;
  server.urlState = {
    languages: [
      { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
      { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
      { languageCode: 'de-DE', prefix: 'de', prefixed: true, isDefault: false },
    ],
    aliases: [],
    current: 'en-US',
  };
});

describe('localizedAlternates and the redirect map', () => {
  it('leaves out a language whose address a rule covers, read for the request’s channel', async () => {
    server.map = vectorMap([vectorRule({ sourcePath: '/de/kontakt' })], { languages: ['pl-PL', 'en-US', 'de-DE'] });
    expect(await localizedAlternates('/kontakt')).toEqual({
      canonical: '/en/kontakt',
      languages: { 'pl-PL': '/pl/kontakt', 'en-US': '/en/kontakt', 'x-default': '/kontakt' },
    });
    expect(reads).toEqual(['b2b']);
  });

  it('keeps every language without a map', async () => {
    expect(await localizedAlternates('/kontakt')).toEqual({
      canonical: '/en/kontakt',
      languages: { 'pl-PL': '/pl/kontakt', 'en-US': '/en/kontakt', 'de-DE': '/de/kontakt', 'x-default': '/kontakt' },
    });
  });

  it('does not ask for the map on a channel without URL languages', async () => {
    server.urlState = { languages: [], aliases: [], current: 'pl-PL' };
    expect(await localizedAlternates('/kontakt')).toEqual({ canonical: '/kontakt' });
    expect(reads).toEqual([]);
  });
});

/**
 * Issue #3208 — what a page passes here (a blog post, a filter landing page) is written only when it
 * pairs two languages or more, map or no map: the sitemap lists a page in one language with no
 * alternates, and the head says the same.
 */
describe('withoutRedirectedAlternates and a page in one language', () => {
  it('writes none for one language and x-default, without a map', async () => {
    expect(await withoutRedirectedAlternates({ 'pl-PL': '/pl/blog/wpis', 'x-default': '/blog/wpis' })).toBeUndefined();
  });

  it('writes none on a channel without URL languages', async () => {
    server.urlState = { languages: [], aliases: [], current: 'pl-PL' };
    expect(await withoutRedirectedAlternates({ 'pl-PL': '/blog/wpis' })).toBeUndefined();
  });

  it('keeps two languages as given', async () => {
    const two = { 'pl-PL': '/pl/blog/wpis', 'en-US': '/en/blog/post', 'x-default': '/blog/wpis' };
    expect(await withoutRedirectedAlternates(two)).toBe(two);
  });
});
