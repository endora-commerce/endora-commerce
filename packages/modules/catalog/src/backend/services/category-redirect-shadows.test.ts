import { describe, expect, it, vi } from 'vitest';
import type { RuleAtSource, RuleAtSourceItem, UrlRedirectRuleReadPort } from '@endora-commerce/contracts';
import { manifest } from '../../manifest.js';
import type { CategoryKeyChannel } from './category-url-key.service.js';
import {
  findRedirectShadows,
  newlyLiveCategoryAddresses,
  RULES_AT_SOURCES_CHUNK,
  rulesAtCategoryAddresses,
  type RedirectShadowSource,
} from './category-redirect-shadows.js';

/**
 * Feature 214 (T063; ruling OQ-4a, research R-19, `contracts/ports-and-events.md` §8) — the
 * redirect-shadow check: which addresses a category key write makes newly live, and which URL
 * redirects rules already sit at them, asked through `urlRedirectRuleReadPort.rulesAtSources` only
 * while `url_redirects` is present.
 */

const RETAIL = '00000000-0000-4000-8000-0000000000a1';
const B2B = '00000000-0000-4000-8000-0000000000b2';
const CATEGORY = '00000000-0000-4000-8000-0000000000c1';
const RULE_ALL_CHANNELS = '00000000-0000-4000-8000-0000000000d1';
const RULE_NEUTRAL = '00000000-0000-4000-8000-0000000000d2';

const channels: CategoryKeyChannel[] = [
  { id: RETAIL, code: 'retail', languages: ['en', 'pl'], defaultLanguage: 'en', prefixDefaultLanguage: true },
  { id: B2B, code: 'b2b', languages: ['en'], defaultLanguage: 'en', prefixDefaultLanguage: false },
];

/** A port that answers from a table of (channel, language, path) → rules, and records each call. */
function fakeSource(present: boolean, answers: Record<string, RuleAtSource[]> = {}) {
  const calls: Array<{ channelId: string; items: RuleAtSourceItem[]; exceptTarget: unknown }> = [];
  const rulesAtSources = vi.fn(async (channelId: string, items: readonly RuleAtSourceItem[], exceptTarget?: unknown) => {
    calls.push({ channelId, items: [...items], exceptTarget });
    return items.map((item) => answers[`${channelId} ${item.languageCode} ${item.logicalPath}`] ?? []);
  });
  const port = vi.fn((): Pick<UrlRedirectRuleReadPort, 'rulesAtSources'> => ({ rulesAtSources }));
  const isPresent = vi.fn(() => present);
  const source: RedirectShadowSource = { isPresent, port };
  return { source, port, isPresent, rulesAtSources, calls };
}

describe('newlyLiveCategoryAddresses', () => {
  it('lists every channel language for a new category: its Global key is live everywhere', () => {
    const out = newlyLiveCategoryAddresses(null, { slug: 'drills', rows: [] }, channels);
    expect(out.map((a) => `${a.channelId === RETAIL ? 'retail' : 'b2b'} ${a.languageCode} ${a.key} ${a.logicalPath} ${a.path}`)).toEqual([
      'retail en drills /c/drills /en/c/drills',
      'retail pl drills /c/drills /pl/c/drills',
      'b2b en drills /c/drills /c/drills',
    ]);
  });

  it('asks nothing about a key that does not change', () => {
    const before = { slug: 'drills', rows: [{ salesChannelId: RETAIL, languageCode: 'pl', key: 'wiertarki' }] };
    expect(newlyLiveCategoryAddresses(before, before, channels)).toEqual([]);
  });

  it('lists only the scope a new Channel × language key lands on', () => {
    const before = { slug: 'drills', rows: [] };
    const after = { slug: 'drills', rows: [{ salesChannelId: RETAIL, languageCode: 'pl', key: 'wiertarki' }] };
    expect(newlyLiveCategoryAddresses(before, after, channels)).toEqual([
      { channelId: RETAIL, channelCode: 'retail', languageCode: 'pl', key: 'wiertarki', logicalPath: '/c/wiertarki', path: '/pl/c/wiertarki' },
    ]);
  });

  it('lists a Channel key at every language of its channel, and a Global key change on every channel', () => {
    const before = { slug: 'drills', rows: [] };
    const channelKey = newlyLiveCategoryAddresses(before, { slug: 'drills', rows: [{ salesChannelId: B2B, languageCode: null, key: 'tools' }] }, channels);
    expect(channelKey.map((a) => `${a.languageCode} ${a.key}`)).toEqual(['en tools']);
    const renamed = newlyLiveCategoryAddresses(before, { slug: 'power-drills', rows: [] }, channels);
    expect(renamed).toHaveLength(3);
    expect(new Set(renamed.map((a) => a.key))).toEqual(new Set(['power-drills']));
  });
});

describe('findRedirectShadows', () => {
  const addresses = newlyLiveCategoryAddresses(
    { slug: 'drills', rows: [] },
    {
      slug: 'drills',
      rows: [
        { salesChannelId: RETAIL, languageCode: 'en', key: 'cordless' },
        { salesChannelId: B2B, languageCode: null, key: 'tools' },
      ],
    },
    channels,
  );

  it('with url_redirects absent: the port is not resolved and nothing is reported', async () => {
    const fake = fakeSource(false);
    expect(await findRedirectShadows(fake.source, CATEGORY, addresses)).toEqual([]);
    expect(fake.isPresent).toHaveBeenCalled();
    expect(fake.port).not.toHaveBeenCalled();
    expect(fake.rulesAtSources).not.toHaveBeenCalled();
  });

  it('with url_redirects present: one call per channel, only the newly live addresses, this category left out', async () => {
    const fake = fakeSource(true, {
      [`${RETAIL} en /c/cordless`]: [{ ruleId: RULE_ALL_CHANNELS, applies: 'always' }],
      [`${B2B} en /c/tools`]: [{ ruleId: RULE_NEUTRAL, applies: 'if_not_found' }],
    });
    const shadows = await findRedirectShadows(fake.source, CATEGORY, addresses);
    expect(fake.calls).toEqual([
      { channelId: RETAIL, items: [{ languageCode: 'en', logicalPath: '/c/cordless' }], exceptTarget: { entityType: 'category', entityId: CATEGORY } },
      { channelId: B2B, items: [{ languageCode: 'en', logicalPath: '/c/tools' }], exceptTarget: { entityType: 'category', entityId: CATEGORY } },
    ]);
    // A rule on all channels and a language-neutral rule are answered by the port; both are reported.
    expect(shadows).toEqual([
      // Each entry names its channel by code: the same path can be shadowed on several channels.
      { channelId: RETAIL, channelCode: 'retail', languageCode: 'en', key: 'cordless', path: '/en/c/cordless', ruleId: RULE_ALL_CHANNELS, applies: 'always' },
      { channelId: B2B, channelCode: 'b2b', languageCode: 'en', key: 'tools', path: '/c/tools', ruleId: RULE_NEUTRAL, applies: 'if_not_found' },
    ]);
  });

  it('makes no call when the write makes nothing newly live', async () => {
    const fake = fakeSource(true);
    expect(await findRedirectShadows(fake.source, CATEGORY, [])).toEqual([]);
    expect(fake.rulesAtSources).not.toHaveBeenCalled();
  });

  it(`asks at most ${RULES_AT_SOURCES_CHUNK} addresses per call, so a large file stays under Postgres's parameter limit`, async () => {
    expect(RULES_AT_SOURCES_CHUNK).toBeLessThanOrEqual(10_000);
    const total = RULES_AT_SOURCES_CHUNK * 2 + 7;
    const many = Array.from({ length: total }, (_, i) => ({
      channelId: RETAIL,
      channelCode: 'retail',
      languageCode: i % 2 === 0 ? 'en' : 'pl',
      key: `key-${i}`,
      logicalPath: `/c/key-${i}`,
      path: `/${i % 2 === 0 ? 'en' : 'pl'}/c/key-${i}`,
    }));
    const last = many[total - 1]!;
    const fake = fakeSource(true, {
      [`${RETAIL} ${many[0]!.languageCode} /c/key-0`]: [{ ruleId: RULE_NEUTRAL, applies: 'if_not_found' }],
      [`${RETAIL} ${last.languageCode} ${last.logicalPath}`]: [{ ruleId: RULE_ALL_CHANNELS, applies: 'always' }],
    });
    const answers = await rulesAtCategoryAddresses(fake.source, null, many);
    expect(fake.calls.map((call) => call.items.length)).toEqual([RULES_AT_SOURCES_CHUNK, RULES_AT_SOURCES_CHUNK, 7]);
    expect(fake.calls.every((call) => call.channelId === RETAIL)).toBe(true);
    // Each address still gets its own answer, whichever chunk asked it.
    expect(answers).toHaveLength(total);
    expect(answers[0]).toEqual([{ ruleId: RULE_NEUTRAL, applies: 'if_not_found' }]);
    expect(answers[total - 1]).toEqual([{ ruleId: RULE_ALL_CHANNELS, applies: 'always' }]);
    expect(answers.slice(1, total - 1).every((rules) => rules.length === 0)).toBe(true);
  });

  it('lets a rejected call propagate: a failing read fails the save rather than skipping the warning', async () => {
    const fake = fakeSource(true);
    fake.rulesAtSources.mockRejectedValueOnce(Object.assign(new Error('url_redirects is off'), { code: 'MODULE_DISABLED' }));
    await expect(findRedirectShadows(fake.source, CATEGORY, addresses)).rejects.toMatchObject({ code: 'MODULE_DISABLED' });
  });
});

describe('catalog manifest — the redirect-shadow edge', () => {
  it('declares urlRedirectRuleReadPort as degrades-without on url_redirects, with what is lost', () => {
    const entry = (manifest.nonBindingDependencies ?? []).find(
      (dependency) => dependency.moduleId === 'url_redirects' && dependency.name === 'urlRedirectRuleReadPort',
    );
    expect(entry).toMatchObject({ moduleId: 'url_redirects', name: 'urlRedirectRuleReadPort', kind: 'degrades-without' });
    expect(entry && 'whenAbsent' in entry ? entry.whenAbsent : '').toMatch(/redirect/i);
    // Not a binding edge: catalog is non-deactivatable, and url_redirects must stay switchable.
    expect(manifest.dependencies ?? []).not.toContain('url_redirects');
  });
});
