import { describe, expect, it } from 'vitest';
import { matchRulesAtSources, type RuleAtSourceRow } from './rules-at-sources.js';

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

const insensitive = { salesChannelId: CHANNEL, caseSensitive: false };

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
    const pl = rule({ sourcePath: '/c/wiertarki', languageCode: 'pl' });
    const neutral = rule({ sourcePath: '/c/wiertarki' });
    const en = rule({ sourcePath: '/c/wiertarki', languageCode: 'en' });
    const [withLanguage, withoutLanguage] = matchRulesAtSources([pl, neutral, en], insensitive, [
      { languageCode: 'PL', logicalPath: '/c/wiertarki' },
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
    expect(matchRulesAtSources([upper], { salesChannelId: CHANNEL, caseSensitive: true }, items)[0]).toEqual([]);
    expect(
      matchRulesAtSources([upper], { salesChannelId: CHANNEL, caseSensitive: true }, [{ languageCode: null, logicalPath: '/c/Drills' }])[0]?.map(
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
