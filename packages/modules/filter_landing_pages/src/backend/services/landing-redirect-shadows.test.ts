import { describe, expect, it } from 'vitest';
import { storefrontPagePath, type RuleAtSource, type RuleAtSourceItem } from '@endora-commerce/contracts';
import type { LandingChannel } from './landing-page-admin.service.js';
import {
  importRedirectShadows,
  landingRedirectShadows,
  newlyLiveLandingAddresses,
  unacceptedShadows,
  type LandingRedirectShadowSource,
} from './landing-redirect-shadows.js';

/**
 * `specs/218-filter-landing-pages/` T072 (FR-031, research R-10) — the redirect-shadow check of a
 * landing page save: which addresses the save gives the page that it did not have, and which URL
 * redirects rules already sit at them (`urlRedirectRuleReadPort.rulesAtSources`). With URL redirects
 * absent the port is not resolved and nothing is reported.
 */

const CHANNEL = '21800000-0000-4000-8000-0000000007c1';
const PAGE = '21800000-0000-4000-8000-000000000701';
const RULE_A = '21800000-0000-4000-8000-0000000007a1';
const RULE_B = '21800000-0000-4000-8000-0000000007a2';

const channel: LandingChannel = { id: CHANNEL, code: 'web', active: true, languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: false };
/** English sits under the channel's prefix for it. */
const EN_PATH = storefrontPagePath({ path: '/c/drills/bosch-drills', languageCode: 'en-US', channel });
const PATHS = new Map([
  ['pl-PL', '/c/wiertarki'],
  ['en-US', '/c/drills'],
]);

function source(answers: Record<string, RuleAtSource[]>, present = true) {
  const calls: Array<{ channelId: string; items: readonly RuleAtSourceItem[]; except?: { entityType: string; entityId: string } }> = [];
  let resolved = 0;
  const value: LandingRedirectShadowSource = {
    isPresent: () => present,
    port: () => {
      resolved += 1;
      return {
        rulesAtSources: async (channelId, items, except) => {
          calls.push({ channelId, items, ...(except === undefined ? {} : { except }) });
          return items.map((item) => answers[`${item.languageCode} ${item.logicalPath}`] ?? []);
        },
      };
    },
  };
  return { value, calls, resolved: () => resolved };
}

describe('newlyLiveLandingAddresses — the addresses a save gives the page that it did not have', () => {
  it('answers every version of a new page, in the channel languages its category has a path in, with the storefront path', () => {
    const addresses = newlyLiveLandingAddresses(channel, PATHS, [
      { languageCode: 'pl-pl', slug: 'Bosch' },
      { languageCode: 'en-US', slug: 'bosch-drills' },
      { languageCode: 'de-DE', slug: 'bosch-bohrer' },
    ], null);
    expect(addresses).toEqual([
      { languageCode: 'pl-PL', logicalPath: '/c/wiertarki/bosch', path: '/c/wiertarki/bosch' },
      { languageCode: 'en-US', logicalPath: '/c/drills/bosch-drills', path: EN_PATH },
    ]);
  });

  it('leaves out an address the page already has, so an unchanged save asks nothing', () => {
    const stored = [
      { languageCode: 'pl-PL', slug: 'bosch' },
      { languageCode: 'en-US', slug: 'bosch-drills' },
    ];
    expect(newlyLiveLandingAddresses(channel, PATHS, stored, stored)).toEqual([]);
    expect(newlyLiveLandingAddresses(channel, PATHS, [{ languageCode: 'pl-PL', slug: 'wiertarki-bosch' }, stored[1]!], stored)).toEqual([
      { languageCode: 'pl-PL', logicalPath: '/c/wiertarki/wiertarki-bosch', path: '/c/wiertarki/wiertarki-bosch' },
    ]);
  });

  it('answers nothing when the category has no address on the channel', () => {
    expect(newlyLiveLandingAddresses(channel, null, [{ languageCode: 'pl-PL', slug: 'bosch' }], null)).toEqual([]);
  });
});

describe('landingRedirectShadows — the rules at those addresses', () => {
  const addresses = [
    { languageCode: 'pl-PL', logicalPath: '/c/wiertarki/bosch', path: '/c/wiertarki/bosch' },
    { languageCode: 'en-US', logicalPath: '/c/drills/bosch-drills', path: EN_PATH },
  ];

  it('answers one shadow per (address, rule), leaving out the rules that target the page itself', async () => {
    const fake = source({
      'pl-PL /c/wiertarki/bosch': [{ ruleId: RULE_A, applies: 'always' }],
      'en-US /c/drills/bosch-drills': [{ ruleId: RULE_B, applies: 'if_not_found' }],
    });
    expect(await landingRedirectShadows(fake.value, CHANNEL, PAGE, addresses)).toEqual([
      { languageCode: 'pl-PL', path: '/c/wiertarki/bosch', ruleId: RULE_A, applies: 'always' },
      { languageCode: 'en-US', path: EN_PATH, ruleId: RULE_B, applies: 'if_not_found' },
    ]);
    expect(fake.calls).toEqual([
      {
        channelId: CHANNEL,
        items: [
          { languageCode: 'pl-PL', logicalPath: '/c/wiertarki/bosch' },
          { languageCode: 'en-US', logicalPath: '/c/drills/bosch-drills' },
        ],
        except: { entityType: 'filter_landing_page', entityId: PAGE },
      },
    ]);
  });

  it('asks without a target to leave out for a new page', async () => {
    const fake = source({});
    expect(await landingRedirectShadows(fake.value, CHANNEL, null, addresses)).toEqual([]);
    expect(fake.calls[0]).not.toHaveProperty('except');
  });

  it('with URL redirects absent, resolves no port and reports nothing', async () => {
    const fake = source({ 'pl-PL /c/wiertarki/bosch': [{ ruleId: RULE_A, applies: 'always' }] }, false);
    expect(await landingRedirectShadows(fake.value, CHANNEL, PAGE, addresses)).toEqual([]);
    expect(fake.resolved()).toBe(0);
  });

  it('asks nothing when no address is new', async () => {
    const fake = source({});
    expect(await landingRedirectShadows(fake.value, CHANNEL, PAGE, [])).toEqual([]);
    expect(fake.resolved()).toBe(0);
  });
});

describe('unacceptedShadows — what the operator has not confirmed', () => {
  it('keeps the shadows whose rule id is not among the accepted ones', () => {
    const shadows = [
      { languageCode: 'pl-PL', path: '/a', ruleId: RULE_A, applies: 'always' as const },
      { languageCode: 'en-US', path: '/b', ruleId: RULE_B, applies: 'if_not_found' as const },
    ];
    expect(unacceptedShadows(shadows, [RULE_A])).toEqual([shadows[1]]);
    expect(unacceptedShadows(shadows, [RULE_A, RULE_B])).toEqual([]);
    expect(unacceptedShadows(shadows, [])).toEqual(shadows);
  });
});

describe('importRedirectShadows — the rules at the addresses an import gives its pages, read once per file', () => {
  const second = '21800000-0000-4000-8000-0000000007c2';
  const addresses = [
    { line: 2, channelId: CHANNEL, languageCode: 'pl-PL', logicalPath: '/c/wiertarki/bosch' },
    { line: 3, channelId: CHANNEL, languageCode: 'en-US', logicalPath: '/c/drills/bosch-drills' },
    { line: 4, channelId: CHANNEL, languageCode: 'pl-PL', logicalPath: '/c/wiertarki/makita' },
  ];

  it('asks once for every address of one channel, and answers the rules per line', async () => {
    const fake = source({
      'pl-PL /c/wiertarki/bosch': [{ ruleId: RULE_A, applies: 'always' }],
      'pl-PL /c/wiertarki/makita': [
        { ruleId: RULE_A, applies: 'always' },
        { ruleId: RULE_B, applies: 'if_not_found' },
      ],
    });
    const found = await importRedirectShadows(fake.value, addresses);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).not.toHaveProperty('except');
    expect(fake.calls[0]!.items).toHaveLength(3);
    expect([...found]).toEqual([
      [2, [{ ruleId: RULE_A, applies: 'always' }]],
      [4, [{ ruleId: RULE_A, applies: 'always' }, { ruleId: RULE_B, applies: 'if_not_found' }]],
    ]);
  });

  it('asks once per channel when the file spans two', async () => {
    const fake = source({});
    await importRedirectShadows(fake.value, [...addresses, { line: 5, channelId: second, languageCode: 'pl-PL', logicalPath: '/c/wiertarki/bosch' }]);
    expect(fake.calls.map((call) => call.channelId)).toEqual([CHANNEL, second]);
  });

  it('with URL redirects absent, or nothing to ask, resolves no port and answers nothing', async () => {
    const absent = source({ 'pl-PL /c/wiertarki/bosch': [{ ruleId: RULE_A, applies: 'always' }] }, false);
    expect((await importRedirectShadows(absent.value, addresses)).size).toBe(0);
    expect(absent.resolved()).toBe(0);
    const empty = source({});
    expect((await importRedirectShadows(empty.value, [])).size).toBe(0);
    expect(empty.resolved()).toBe(0);
  });
});
