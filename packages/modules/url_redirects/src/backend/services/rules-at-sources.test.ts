import { describe, expect, it } from 'vitest';
import type { ChannelUrlFacts } from '@endora-commerce/contracts';
import { foldedSourcesOf, matchRulesAtSources, type RuleAtSourceRow, type RulesAtSourcesChannel } from './rules-at-sources.js';

/**
 * Issue #2682 (amendment to `specs/213-url-redirects/`, needed by spec 214's redirect-shadow
 * check) — `urlRedirectRuleReadPort.rulesAtSources`: per item, the enabled rules whose **exact**
 * source is that logical path on the channel or on all channels, in that language or
 * language-neutral, leaving out rules that target `exceptTarget`.
 */

const CHANNEL = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';

let seq = 0;
function rule(over: Partial<RuleAtSourceRow> & { sourcePath: string }): RuleAtSourceRow {
  seq += 1;
  return {
    id: `00000000-0000-4000-9000-${String(seq).padStart(12, '0')}`,
    salesChannelId: CHANNEL,
    languageCode: null,
    matchType: 'exact',
    sourcePathFolded: over.sourcePath.toLowerCase(),
    queryHandling: 'ignore',
    sourceQuery: null,
    enabled: true,
    applies: 'always',
    targetEntityType: null,
    targetEntityId: null,
    ...over,
  };
}

/** Polish unprefixed, English under `/en`. */
const UNPREFIXED: ChannelUrlFacts = { languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: false };

const insensitive: RulesAtSourcesChannel = { salesChannelId: CHANNEL, caseSensitive: false, urlFacts: UNPREFIXED };
const sensitive: RulesAtSourcesChannel = { salesChannelId: CHANNEL, caseSensitive: true, urlFacts: UNPREFIXED };

describe('matchRulesAtSources (#2682)', () => {
  it('answers one list per item, in the order asked, with each rule id and its applies', () => {
    const a = rule({ sourcePath: '/c/drills', applies: 'always' });
    const b = rule({ sourcePath: '/c/saws', applies: 'if_not_found' });
    const out = matchRulesAtSources([a, b], insensitive, [
      { languageCode: null, logicalPath: '/c/saws' },
      { languageCode: null, logicalPath: '/c/none' },
      { languageCode: null, logicalPath: '/c/drills' },
    ]);
    expect(out).toEqual([[{ ruleId: b.id, applies: 'if_not_found' }], [], [{ ruleId: a.id, applies: 'always' }]]);
  });

  it('matches the rules of the channel and of all channels, not another channel', () => {
    const own = rule({ sourcePath: '/c/drills' });
    const all = rule({ sourcePath: '/c/drills', salesChannelId: null });
    const other = rule({ sourcePath: '/c/drills', salesChannelId: OTHER });
    const [found] = matchRulesAtSources([own, all, other], insensitive, [{ languageCode: null, logicalPath: '/c/drills' }]);
    expect(found?.map((r) => r.ruleId).sort()).toEqual([own.id, all.id].sort());
  });

  it('matches a rule in the item language or language-neutral, not in another language', () => {
    const pl = rule({ sourcePath: '/c/wiertarki', languageCode: 'pl-PL' });
    const neutral = rule({ sourcePath: '/c/wiertarki' });
    const en = rule({ sourcePath: '/c/wiertarki', languageCode: 'en-US' });
    const [withLanguage, withoutLanguage] = matchRulesAtSources([pl, neutral, en], insensitive, [
      { languageCode: 'PL-pl', logicalPath: '/c/wiertarki' },
      { languageCode: null, logicalPath: '/c/wiertarki' },
    ]);
    expect(withLanguage?.map((r) => r.ruleId).sort()).toEqual([pl.id, neutral.id].sort());
    // An item with no language is answered by language-neutral rules only.
    expect(withoutLanguage?.map((r) => r.ruleId)).toEqual([neutral.id]);
  });

  it('matches exact rules only, and only enabled ones', () => {
    const exact = rule({ sourcePath: '/c/drills' });
    const prefix = rule({ sourcePath: '/c/drills', matchType: 'prefix' });
    const pattern = rule({ sourcePath: '/c/drills', matchType: 'pattern' });
    const disabled = rule({ sourcePath: '/c/drills', enabled: false });
    const [found] = matchRulesAtSources([exact, prefix, pattern, disabled], insensitive, [{ languageCode: null, logicalPath: '/c/drills' }]);
    expect(found?.map((r) => r.ruleId)).toEqual([exact.id]);
  });

  it('leaves out a rule bound to a query: it fires only with that query, never on the bare address', () => {
    const bound = rule({ sourcePath: '/c/drills', queryHandling: 'match', sourceQuery: [['page', '2']] });
    const passing = rule({ sourcePath: '/c/drills', queryHandling: 'pass' });
    const [found] = matchRulesAtSources([bound, passing], insensitive, [{ languageCode: null, logicalPath: '/c/drills' }]);
    expect(found?.map((r) => r.ruleId)).toEqual([passing.id]);
  });

  it('compares paths as the compiled map does: normalised, case-folded unless the channel is case-sensitive', () => {
    const upper = rule({ sourcePath: '/c/Drills' });
    const items = [{ languageCode: null, logicalPath: '//c/drills/' }];
    expect(matchRulesAtSources([upper], insensitive, items)[0]?.map((r) => r.ruleId)).toEqual([upper.id]);
    expect(matchRulesAtSources([upper], sensitive, items)[0]).toEqual([]);
    expect(
      matchRulesAtSources([upper], sensitive, [{ languageCode: null, logicalPath: '/c/Drills' }])[0]?.map(
        (r) => r.ruleId,
      ),
    ).toEqual([upper.id]);
  });

  it('answers an empty list for a path no rule can match (invalid encoding, a dot segment)', () => {
    const any = rule({ sourcePath: '/c/drills' });
    expect(matchRulesAtSources([any], insensitive, [
      { languageCode: null, logicalPath: '/c/%zz' },
      { languageCode: null, logicalPath: '/c/../drills' },
    ])).toEqual([[], []]);
  });

  it('leaves out the rules that target exceptTarget, and keeps those targeting another entity', () => {
    const own = rule({ sourcePath: '/c/drills', targetEntityType: 'category', targetEntityId: 'cat-1' });
    const other = rule({ sourcePath: '/c/drills', targetEntityType: 'category', targetEntityId: 'cat-2' });
    const product = rule({ sourcePath: '/c/drills', targetEntityType: 'product', targetEntityId: 'cat-1' });
    const [found] = matchRulesAtSources([own, other, product], insensitive, [{ languageCode: null, logicalPath: '/c/drills' }], {
      entityType: 'category',
      entityId: 'cat-1',
    });
    expect(found?.map((r) => r.ruleId).sort()).toEqual([other.id, product.id].sort());
  });

  it('orders each list by rule id, so the answer does not depend on read order', () => {
    const a = rule({ sourcePath: '/c/drills' });
    const b = rule({ sourcePath: '/c/drills', salesChannelId: null });
    const ids = [a.id, b.id].sort();
    expect(matchRulesAtSources([b, a], insensitive, [{ languageCode: null, logicalPath: '/c/drills' }])[0]?.map((r) => r.ruleId)).toEqual(ids);
  });
});

/**
 * The storefront matches a rule with no language against the path in the browser (`/en/c/x`), and
 * a language rule against the path without its language prefix (`/c/x`): the read answers each
 * rule at the address it fires on, so a rule with no language is compared with the item's page
 * path in its language, as `storefrontPagePath` composes it.
 */
describe('matchRulesAtSources — rules with no language compare with the browser path', () => {
  const ids = (list: readonly { ruleId: string }[] | undefined) => (list ?? []).map((r) => r.ruleId).sort();
  const PREFIXED: ChannelUrlFacts = { ...UNPREFIXED, prefixDefaultLanguage: true };
  const VARIANTS: ChannelUrlFacts = { languages: ['pl-PL', 'en-US', 'en-GB'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: false };
  const on = (urlFacts: ChannelUrlFacts | null, caseSensitive = false): RulesAtSourcesChannel => ({ salesChannelId: CHANNEL, caseSensitive, urlFacts });

  it('answers a rule at /en/c/cordless for the English page /c/cordless, not for the Polish one', () => {
    const atEnglish = rule({ sourcePath: '/en/c/cordless' });
    const [en, pl, none] = matchRulesAtSources([atEnglish], on(UNPREFIXED), [
      { languageCode: 'en-US', logicalPath: '/c/cordless' },
      { languageCode: 'pl-PL', logicalPath: '/c/cordless' },
      { languageCode: null, logicalPath: '/c/cordless' },
    ]);
    expect(ids(en)).toEqual([atEnglish.id]);
    expect(pl).toEqual([]);
    expect(none).toEqual([]);
  });

  it('answers a rule at /c/cordless for the unprefixed default language only, not for English under /en', () => {
    const bare = rule({ sourcePath: '/c/cordless' });
    const [en, pl, none] = matchRulesAtSources([bare], on(UNPREFIXED), [
      { languageCode: 'en-US', logicalPath: '/c/cordless' },
      { languageCode: 'pl-PL', logicalPath: '/c/cordless' },
      { languageCode: null, logicalPath: '/c/cordless' },
    ]);
    expect(en).toEqual([]);
    expect(ids(pl)).toEqual([bare.id]);
    // An item with no language is compared as given.
    expect(ids(none)).toEqual([bare.id]);
  });

  it('with the default language prefixed, answers /pl/c/x for the Polish page and not /c/x', () => {
    const prefixed = rule({ sourcePath: '/pl/c/x' });
    const bare = rule({ sourcePath: '/c/x' });
    const [pl] = matchRulesAtSources([prefixed, bare], on(PREFIXED), [{ languageCode: 'pl-PL', logicalPath: '/c/x' }]);
    expect(ids(pl)).toEqual([prefixed.id]);
  });

  it('with two English variants, answers each variant at its full-tag prefix, never at the shared /en', () => {
    const us = rule({ sourcePath: '/en-us/c/x' });
    const gb = rule({ sourcePath: '/en-gb/c/x' });
    const alias = rule({ sourcePath: '/en/c/x' });
    const [enUs, enGb] = matchRulesAtSources([us, gb, alias], on(VARIANTS), [
      { languageCode: 'en-US', logicalPath: '/c/x' },
      { languageCode: 'en-GB', logicalPath: '/c/x' },
    ]);
    expect(ids(enUs)).toEqual([us.id]);
    expect(ids(enGb)).toEqual([gb.id]);
  });

  it('still compares a language rule with the logical path: /c/akku is answered, /en/c/akku is not', () => {
    const logical = rule({ sourcePath: '/c/akku', languageCode: 'en-US' });
    const withPrefix = rule({ sourcePath: '/en/c/akku', languageCode: 'en-US' });
    const [en] = matchRulesAtSources([logical, withPrefix], on(UNPREFIXED), [{ languageCode: 'en-US', logicalPath: '/c/akku' }]);
    expect(ids(en)).toEqual([logical.id]);
  });

  it('answers only language rules for an item in a language the channel does not serve, without throwing', () => {
    const german = rule({ sourcePath: '/c/x', languageCode: 'de-DE' });
    const bare = rule({ sourcePath: '/c/x' });
    const underDe = rule({ sourcePath: '/de/c/x' });
    const [de] = matchRulesAtSources([german, bare, underDe], on(UNPREFIXED), [{ languageCode: 'de-DE', logicalPath: '/c/x' }]);
    expect(ids(de)).toEqual([german.id]);
    // A channel whose URL facts are unknown: the same, for every language.
    const [unknown] = matchRulesAtSources([bare], on(null), [{ languageCode: 'pl-PL', logicalPath: '/c/x' }]);
    expect(unknown).toEqual([]);
  });

  it('keeps the case on a case-sensitive channel, with the prefix lower-case as the storefront writes it', () => {
    const mixed = rule({ sourcePath: '/en/c/Cordless' });
    const upperPrefix = rule({ sourcePath: '/EN/c/Cordless' });
    const items = [
      { languageCode: 'en-US', logicalPath: '/c/Cordless' },
      { languageCode: 'en-US', logicalPath: '/c/cordless' },
    ];
    const [exact, other] = matchRulesAtSources([mixed, upperPrefix], on(UNPREFIXED, true), items);
    expect(ids(exact)).toEqual([mixed.id]);
    expect(other).toEqual([]);
    const [folded] = matchRulesAtSources([mixed, upperPrefix], on(UNPREFIXED, false), items);
    expect(ids(folded)).toEqual([mixed.id, upperPrefix.id].sort());
  });

  it('foldedSourcesOf collects the logical path and the browser path of each item, folded', () => {
    const folded = foldedSourcesOf(
      [
        { languageCode: 'en-US', logicalPath: '/c/Cordless' },
        { languageCode: 'pl-PL', logicalPath: '/c/x' },
        { languageCode: null, logicalPath: '/c/y' },
        { languageCode: 'de-DE', logicalPath: '/c/z' },
        { languageCode: 'en-US', logicalPath: '/c/%zz' },
      ],
      UNPREFIXED,
    );
    expect(folded.sort()).toEqual(['/c/cordless', '/c/x', '/c/y', '/c/z', '/en/c/cordless'].sort());
    expect(foldedSourcesOf([{ languageCode: 'pl-PL', logicalPath: '/c/x' }], PREFIXED).sort()).toEqual(['/c/x', '/pl/c/x']);
  });
});
