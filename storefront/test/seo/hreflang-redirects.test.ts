import { describe, expect, it } from 'vitest';
import type { CompiledRedirectMap } from '@endora-commerce/contracts/url-redirect-matcher';
import { vectorMap, vectorRule } from '@endora-commerce/contracts/url-redirect-matcher.vectors';
import {
  ALTERNATES_MAP_BUDGET_MS,
  createAlternatesFilter,
  dropRedirectedAlternates,
} from '../../lib/seo/hreflang-redirects';

/**
 * Issue #3041 — a page's `hreflang` alternates name no address that a public URL redirect rule
 * covers, so the head agrees with the sitemap, which leaves such an address out
 * (`specs/213-url-redirects/` FR-038). Decided by the channel's public map and the matcher the
 * middleware applies, so the head and the redirect agree by construction.
 */

const STATE = {
  languages: [
    { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
    { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
    { languageCode: 'de-DE', prefix: 'de', prefixed: true, isDefault: false },
  ],
  aliases: [],
} as const;

const PAGE = {
  'pl-PL': '/pl/promo-page',
  'en-US': '/en/promo-page',
  'de-DE': '/de/promo-page',
  'x-default': '/promo-page',
} as const;

function mapOf(...rules: Parameters<typeof vectorRule>[0][]): CompiledRedirectMap {
  return vectorMap(rules.map((rule, index) => vectorRule({ id: `00000000-0000-4000-8000-00000000000${index + 1}`, ...rule })), {
    languages: ['pl-PL', 'en-US', 'de-DE'],
  });
}

describe('dropRedirectedAlternates', () => {
  it('drops the language a rule covers, and the x-default with the default language (the issue’s example)', () => {
    const map = mapOf({ sourcePath: '/pl/promo-page', target: { kind: 'path', path: '/pl/c/tools' } });
    expect(dropRedirectedAlternates(map, PAGE, STATE)).toEqual({ 'en-US': '/en/promo-page', 'de-DE': '/de/promo-page' });
  });

  it('drops the language a language rule covers, matched on the logical path', () => {
    const map = mapOf({ sourcePath: '/promo-page', languageCode: 'de-DE' });
    expect(dropRedirectedAlternates(map, PAGE, STATE)).toEqual({
      'pl-PL': '/pl/promo-page',
      'en-US': '/en/promo-page',
      'x-default': '/promo-page',
    });
  });

  it('drops only the x-default when a rule covers the unprefixed address', () => {
    const map = mapOf({ sourcePath: '/promo-page' });
    expect(dropRedirectedAlternates(map, PAGE, STATE)).toEqual({
      'pl-PL': '/pl/promo-page',
      'en-US': '/en/promo-page',
      'de-DE': '/de/promo-page',
    });
  });

  it('writes no alternates when only one language is left', () => {
    const map = mapOf(
      { sourcePath: '/pl/promo-page' },
      { sourcePath: '/de/promo-page' },
    );
    expect(dropRedirectedAlternates(map, PAGE, STATE)).toBeUndefined();
  });

  it('reads the path of an absolute alternate', () => {
    const map = mapOf({ sourcePath: '/en/promo-page' });
    const absolute = { 'pl-PL': 'https://shop.example/pl/promo-page', 'en-US': 'https://shop.example/en/promo-page', 'de-DE': 'https://shop.example/de/promo-page' };
    expect(dropRedirectedAlternates(map, absolute, STATE)).toEqual({
      'pl-PL': 'https://shop.example/pl/promo-page',
      'de-DE': 'https://shop.example/de/promo-page',
    });
  });

  it('keeps an alternate a rule bound to a query does not fire on', () => {
    const map = mapOf({ sourcePath: '/en/promo-page', queryHandling: 'match', sourceQuery: [['ref', 'mail']] });
    expect(dropRedirectedAlternates(map, PAGE, STATE)).toBe(PAGE);
  });

  it('answers the alternates it was given when nothing is covered, when there is no map, and when there are none', () => {
    const map = mapOf({ sourcePath: '/somewhere-else' });
    expect(dropRedirectedAlternates(map, PAGE, STATE)).toBe(PAGE);
    expect(dropRedirectedAlternates(null, PAGE, STATE)).toBe(PAGE);
    expect(dropRedirectedAlternates(map, undefined, STATE)).toBeUndefined();
  });
});

describe('createAlternatesFilter — a render never waits for the map', () => {
  const covered = mapOf({ sourcePath: '/pl/promo-page' });

  it('filters with the map when it answers within the budget', async () => {
    const filter = createAlternatesFilter({ readMap: async () => covered, delay: () => new Promise(() => undefined) });
    expect(await filter(PAGE, { channelCode: 'b2b', state: STATE })).toEqual({ 'en-US': '/en/promo-page', 'de-DE': '/de/promo-page' });
  });

  it('keeps the alternates as they are when the map does not answer within the budget', async () => {
    const asked: number[] = [];
    const filter = createAlternatesFilter({
      readMap: () => new Promise(() => undefined),
      delay: async (ms) => {
        asked.push(ms);
      },
    });
    expect(await filter(PAGE, { channelCode: 'b2b', state: STATE })).toBe(PAGE);
    expect(asked).toEqual([ALTERNATES_MAP_BUDGET_MS]);
  });

  it('has a budget well below every other read of the page head', () => {
    // The page head's other backend reads are given `READ_TIMEOUT_MS` (10 s); the crawler-policy
    // cache serves a stale answer after 150 ms. The map is given no more than that.
    expect(ALTERNATES_MAP_BUDGET_MS).toBeLessThanOrEqual(150);
  });

  it('keeps the alternates as they are when the map cannot be read', async () => {
    const filter = createAlternatesFilter({ readMap: async () => null, delay: () => new Promise(() => undefined) });
    expect(await filter(PAGE, { channelCode: 'b2b', state: STATE })).toBe(PAGE);
  });

  it('does not read the map for a page without alternates', async () => {
    let reads = 0;
    const filter = createAlternatesFilter({
      readMap: async () => {
        reads += 1;
        return covered;
      },
      delay: () => new Promise(() => undefined),
    });
    expect(await filter(undefined, { channelCode: 'b2b', state: STATE })).toBeUndefined();
    expect(reads).toBe(0);
  });
});
