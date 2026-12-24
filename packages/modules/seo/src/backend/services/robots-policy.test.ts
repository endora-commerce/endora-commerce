import { describe, expect, it } from 'vitest';
import { storefrontRobotsPolicySchema } from '@endora-commerce/contracts';
import { manifest } from '../../manifest.js';
import {
  DEFAULT_ROBOTS_SETTING_CODE,
  DEFAULT_ROBOTS_TOKENS,
  FILTERED_LISTINGS_SETTING_CODE,
  FILTERED_LISTINGS_TOKENS,
  UnknownFilteredListingsTokenError,
  UnknownRobotsTokenError,
  filteredListingPolicyForToken,
  robotsPolicyForToken,
} from './robots-policy.js';

/**
 * The stored token ↔ `{ index, follow }` mapping
 * (`specs/144-seo-search-engine-robots/contracts/crawler-policy.md` §1).
 *
 * The four tokens are written twice — as the dropdown's `enumOptions` in the
 * manifest, which is a static declaration, and as the keys of the mapping. The
 * first case below is what holds the two to each other: a choice an operator
 * can pick and the mapping does not know would be served as "no restriction".
 */
describe('robotsPolicyForToken', () => {
  const declared = manifest.settings?.settings.find(
    (setting) => setting.code === DEFAULT_ROBOTS_SETTING_CODE,
  );

  it('knows exactly the choices the manifest offers', () => {
    expect(declared?.enumOptions).toEqual([...DEFAULT_ROBOTS_TOKENS]);
  });

  it.each([
    ['INDEX, FOLLOW', { index: true, follow: true }],
    ['NOINDEX, FOLLOW', { index: false, follow: true }],
    ['INDEX, NOFOLLOW', { index: true, follow: false }],
    ['NOINDEX, NOFOLLOW', { index: false, follow: false }],
  ])('maps %s', (token, policy) => {
    expect(robotsPolicyForToken(token)).toEqual(policy);
  });

  it('is total over the declared choices and each answer fits the wire schema', () => {
    const answers = DEFAULT_ROBOTS_TOKENS.map((token) => robotsPolicyForToken(token));
    for (const answer of answers) {
      expect(storefrontRobotsPolicySchema.safeParse(answer).success).toBe(true);
    }
    // Four choices, four different policies: no two tokens collapse into one.
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(4);
  });

  /**
   * A stored value this build cannot read is a **failure**, not "no
   * restriction".
   *
   * The settings API refuses such a value on write, so reaching this takes a
   * row written around it. Answering `{ index: true, follow: true }` for it
   * would be a definitive answer: a storefront holding `noindex` for the
   * channel would replace it within a minute and put the shop back into search
   * on the strength of a value nobody chose. Throwing makes the endpoint answer
   * `500`, which a storefront reads as "could not ask" and keeps what it knew.
   * (`specs/144-seo-search-engine-robots/tasks.md` T007 asked for the
   * permissive answer; this is the deviation.)
   */
  it.each([
    ['a token outside the list', 'NOINDEX'],
    ['a differently spelled token', 'noindex, nofollow'],
    ['the empty string', ''],
    ['an inherited object key', 'toString'],
    ['a boolean', false],
    ['null', null],
    ['undefined', undefined],
  ])('refuses %s rather than answering no restriction', (_label, token) => {
    expect(() => robotsPolicyForToken(token)).toThrow(UnknownRobotsTokenError);
  });

  it('names the setting and the value it could not read', () => {
    try {
      robotsPolicyForToken('NOINDEX');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(UnknownRobotsTokenError);
      expect((error as UnknownRobotsTokenError).token).toBe('NOINDEX');
      expect((error as Error).message).toContain(DEFAULT_ROBOTS_SETTING_CODE);
      expect((error as Error).message).toContain('"NOINDEX"');
    }
  });
});

/** `specs/218-filter-landing-pages/contracts/seo-listing-robots.md` §1 (FR-071). */
describe('filteredListingPolicyForToken', () => {
  const declared = manifest.settings?.settings.find((setting) => setting.code === FILTERED_LISTINGS_SETTING_CODE);

  it('knows exactly the choices the manifest offers, "two or more filters" by default', () => {
    expect(declared?.enumOptions).toEqual([...FILTERED_LISTINGS_TOKENS]);
    expect(declared?.defaultValue).toBe('two_or_more_filters');
    expect(declared?.salesChannelCodes).toBeUndefined();
  });

  it.each([
    ['two_or_more_filters', 2],
    ['never', null],
  ])('maps %s', (token, noindexFromFilterCount) => {
    expect(filteredListingPolicyForToken(token)).toEqual({ noindexFromFilterCount });
  });

  it.each([['Never'], [''], ['toString'], [2], [null], [undefined]])('refuses %j, naming the setting', (token) => {
    expect(() => filteredListingPolicyForToken(token)).toThrow(UnknownFilteredListingsTokenError);
    expect(() => filteredListingPolicyForToken(token)).toThrow(FILTERED_LISTINGS_SETTING_CODE);
  });

  it('has no setting for search results: their noindex is the storefront routes\u2019 own (ruling C)', () => {
    expect((manifest.settings?.settings ?? []).filter((setting) => /search|query/.test(setting.code))).toEqual([]);
  });
});

/**
 * `specs/220-page-robots-canonical/` T008 — a page's own robots directive is stored in the same four
 * spellings and read by the same map: one vocabulary, one interpreter (research R-2).
 */
describe('pageRobotsForToken (220 T008)', () => {
  it.each([
    ['INDEX, FOLLOW', { index: true, follow: true }],
    ['NOINDEX, FOLLOW', { index: false, follow: true }],
    ['INDEX, NOFOLLOW', { index: true, follow: false }],
    ['NOINDEX, NOFOLLOW', { index: false, follow: false }],
  ])('maps %s', async (token, policy) => {
    const { pageRobotsForToken } = await import('./robots-policy.js');
    expect(pageRobotsForToken(token)).toEqual(policy);
  });

  it('knows exactly the page tokens the contracts declare', async () => {
    const { SEO_PAGE_ROBOTS_TOKENS } = await import('@endora-commerce/contracts');
    expect([...SEO_PAGE_ROBOTS_TOKENS]).toEqual([...DEFAULT_ROBOTS_TOKENS]);
  });

  it.each(['noindex, follow', 'NONE', '', null, 7])('throws for the stored value %j, as the default does', async (token) => {
    const { UnknownPageRobotsTokenError, pageRobotsForToken } = await import('./robots-policy.js');
    expect(() => pageRobotsForToken(token)).toThrow(UnknownPageRobotsTokenError);
  });
});
