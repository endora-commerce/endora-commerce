import { describe, expect, it } from 'vitest';
import {
  addressClassKey,
  channelUrlLanguageAliases,
  channelUrlLanguages,
  matchRedirect,
  storefrontPagePath,
  type AddressClass,
  type UrlAddressSource,
  type UrlRedirectRuleInput,
} from '@endora-commerce/contracts';
import { UrlAddressSourceRegistry } from './address-source-registry.js';
import { browserSourceFolded } from '../commands/automatic.commands.js';
import { compileChannel, type CompilerChannel, type CompilerRule } from './compiler.js';
import { hopLanguages } from './hop-language.js';
import { RuleValidator, type RuleValidatorDeps } from './rule-validator.js';
import { matchRulesAtSources } from './rules-at-sources.js';
import { pagesAtSource, pagesAtTarget } from './source-page.js';

/**
 * Issue #2896: "is there a live page where this rule sits?" has one answer in the compile, the rule
 * validator and `rulesAtSources`, and it is the request-time matcher's. The table takes the matcher's
 * own answer to a request for the page as the truth and holds the three to it, for a default
 * language with and without a prefix, a rule with and without a language, a bare and a prefixed
 * source, and both settings of when a rule applies.
 */

const CHANNEL = '28960000-0000-4000-8000-0000000000c1';
const RULE = '28960000-0000-4000-8000-000000000001';
const PATH = '/c/x';

const base = { id: CHANNEL, active: true, anonymousAccess: true, defaultLanguage: 'pl-PL', languages: ['pl-PL', 'en-US'], caseSensitive: false, notFoundLog: false };
const ARRANGEMENTS: readonly [string, CompilerChannel][] = [
  ['the default language has no prefix', { ...base, prefixDefaultLanguage: false }],
  ['the default language has a prefix', { ...base, prefixDefaultLanguage: true }],
  ['no prefix, two variants of English', { ...base, prefixDefaultLanguage: false, languages: ['pl-PL', 'en-US', 'en-GB'] }],
];
const SOURCES = [PATH, `/pl${PATH}`, `/en${PATH}`, `/en-us${PATH}`, `/EN${PATH}`];

function pageSource(live: string): UrlAddressSource {
  return {
    entityType: 'category',
    changeEvents: [],
    tracksMoves: false,
    compileAddresses: async () => new Map(),
    visibleAddress: async () => null,
    classifyPaths: async (_channelId, items) =>
      new Map<string, AddressClass>(
        items.map((item) => addressClassKey(item.languageCode, item.logicalPath)).filter((key) => key === live).map((key) => [key, 'live']),
      ),
    resolveKeys: async () => new Map(),
    visibleToAdmin: async () => new Set(),
    missing: async () => new Set(),
    formerAddresses: async () => ({ items: [], next: null }),
  };
}

function validatorOver(channel: CompilerChannel, source: UrlAddressSource): RuleValidator {
  const registry = new UrlAddressSourceRegistry();
  registry.register(source, 'catalog');
  const deps: RuleValidatorDeps = {
    channels: async () => [channel],
    settings: { getMany: async (codes) => new Map(codes.map((code) => [code, { ok: false as const, error: 'not_registered' as const }])) },
    registry,
    store: { findIdByNaturalKeyHash: async () => null, countInForce: async (ids) => new Map(ids.map((id) => [id, { rules: 0, patterns: 0 }])), findCaseVariants: async () => [] },
  };
  return new RuleValidator(deps);
}

function compilerRule(source: string, languageCode: string | null, applies: 'always' | 'if_not_found'): CompilerRule {
  return {
    id: RULE,
    salesChannelId: CHANNEL,
    languageCode,
    matchType: 'exact',
    sourcePath: source,
    sourcePathFolded: source.toLowerCase(),
    sourceQuery: null,
    queryHandling: 'ignore',
    applies,
    statusCode: 301,
    targetKind: 'path',
    targetPath: '/target',
    targetUrl: null,
    targetEntityType: null,
    targetEntityId: null,
    keepRemainder: false,
    enabled: true,
    origin: 'manual',
    createdAt: new Date(Date.UTC(2026, 0, 1)),
    updatedAt: new Date(Date.UTC(2026, 0, 1)),
  };
}

const languagesOf = (channel: CompilerChannel) => ({ urlLanguages: channelUrlLanguages(channel), aliases: channelUrlLanguageAliases(channel) });

describe('a rule on a live page: one answer, the matcher\'s (issue #2896)', () => {
  for (const [name, channel] of ARRANGEMENTS) {
    for (const pageLanguage of channel.languages) {
      it(`${name}; the page is in ${pageLanguage}`, async () => {
        const source = pageSource(addressClassKey(pageLanguage, PATH));
        const sources = { list: () => [{ source }], lookup: () => null };
        const validator = validatorOver(channel, source);
        const pagePath = storefrontPagePath({ path: PATH, languageCode: pageLanguage, channel });
        const request = { rawPath: pagePath, search: '', language: hopLanguages(pagePath, languagesOf(channel))[0] ?? null };
        const seen = { on: 0, off: 0, waiting: 0 };

        for (const ruleSource of SOURCES) {
          for (const languageCode of [null, ...channel.languages]) {
            // Truth: the rule, in force with nothing known to be live, answers a request for the page.
            const inForce = await compileChannel({
              channel,
              rules: [compilerRule(ruleSource, languageCode, 'always')],
              allowedHosts: [],
      ownHosts: [],
              sources: { list: () => [], lookup: () => null },
              previous: null,
            });
            const on = matchRedirect(inForce.publicMap, request) !== null;
            // An address the storefront redirects to the page: the page's owner still has the visitor.
            const landing = languageCode === null ? (hopLanguages(ruleSource, languagesOf(channel))[0] ?? null) : null;
            const redirected = !on && landing !== null && landing.code === pageLanguage && landing.logicalPath === PATH;
            const where = `${ruleSource} in ${languageCode ?? 'no language'}`;
            seen[on ? 'on' : redirected ? 'waiting' : 'off'] += 1;

            const [port] = matchRulesAtSources(
              [{ ...compilerRule(ruleSource, languageCode, 'always') }],
              { salesChannelId: CHANNEL, caseSensitive: false, urlFacts: channel },
              [{ languageCode: pageLanguage, logicalPath: PATH }],
            );
            expect((port ?? []).length > 0, `port: ${where}`).toBe(on);

            for (const applies of ['always', 'if_not_found'] as const) {
              const compiled = await compileChannel({ channel, rules: [compilerRule(ruleSource, languageCode, applies)], allowedHosts: [], ownHosts: [], sources, previous: null });
              const input: UrlRedirectRuleInput = {
                salesChannelId: CHANNEL,
                languageCode,
                matchType: 'exact',
                source: ruleSource,
                queryHandling: 'ignore',
                applies,
                statusCode: 301,
                target: { kind: 'path', path: '/target' },
                enabled: true,
                note: null,
              };
              const checked = await validator.validate(input);
              const said = [...checked.refusals, ...checked.warnings].map((issue) => issue.code);
              const flagged = compiled.warnings.map((warning) => warning.code);
              if (applies === 'always') {
                expect(flagged, `compile, always: ${where}`).toEqual(on ? ['shadows_live_page'] : []);
                expect(said, `form, always: ${where}`).toEqual(on ? ['URL_REDIRECT_SHADOWS_LIVE_PAGE'] : []);
              } else {
                expect(flagged, `compile, if not found: ${where}`).toEqual(on ? ['shadowed_by_live_page'] : redirected ? ['behind_redirect_to_live_page'] : []);
                expect(compiled.publicMap.rules.id, `map, if not found: ${where}`).toEqual(on || redirected ? [] : [RULE]);
                expect(said, `form, if not found: ${where}`).toEqual(on ? ['SHADOWED_BY_LIVE_PAGE'] : redirected ? ['BEHIND_REDIRECT_TO_LIVE_PAGE'] : []);
              }
            }
          }
        }
        // Not vacuous.
        expect(seen.on).toBeGreaterThan(0);
        expect(seen.off).toBeGreaterThan(0);
      });
    }
  }

  // An automatic redirect asks which address a moved page had; a rule there must be on that page.
  it('gives a moved page the address the automatic redirects look for a rule at', () => {
    let asked = 0;
    for (const [name, channel] of ARRANGEMENTS) {
      const languages = { urlLanguages: channelUrlLanguages(channel), aliases: channelUrlLanguageAliases(channel) };
      for (const { languageCode } of languages.urlLanguages) {
        const moved = { entityType: 'category', entityId: 'c', salesChannelId: CHANNEL, languageCode, logicalPath: '/c/new' };
        const address = browserSourceFolded(moved, PATH, new Map([[CHANNEL, languages]]));
        const where = `${name}: ${languageCode}`;
        expect(address, where).not.toBeNull();
        expect(pagesAtSource({ sourcePath: address!, languageCode: null }, channel, false).served, where).toEqual({ languageCode, logicalPath: PATH });
        asked += 1;
      }
    }
    expect(asked).toBeGreaterThan(ARRANGEMENTS.length);
  });

  it('says where the storefront only redirects to a page', () => {
    const [, unprefixed] = ARRANGEMENTS[0]!;
    const [, prefixed] = ARRANGEMENTS[1]!;
    const [, variants] = ARRANGEMENTS[2]!;
    const page = (languageCode: string) => ({ languageCode, logicalPath: PATH });
    const at = (channel: CompilerChannel, sourcePath: string) => pagesAtSource({ sourcePath, languageCode: null }, channel, false);
    expect(at(prefixed, PATH)).toEqual({ served: null, redirected: page('pl-PL') });
    expect(at(prefixed, `/pl${PATH}`)).toEqual({ served: page('pl-PL'), redirected: null });
    expect(at(unprefixed, `/pl${PATH}`)).toEqual({ served: null, redirected: page('pl-PL') });
    expect(at(unprefixed, `/en${PATH}`)).toEqual({ served: page('en-US'), redirected: null });
    expect(at(variants, `/en${PATH}`)).toEqual({ served: null, redirected: page('en-US') });
    expect(at(variants, `/en-gb${PATH}`)).toEqual({ served: page('en-GB'), redirected: null });
  });

  it('compares both spellings of an accented address as one', () => {
    const [, channel] = ARRANGEMENTS[0]!;
    expect(pagesAtSource({ sourcePath: '/c/z\u0307o\u0301\u0142te', languageCode: null }, channel, false)).toEqual(
      pagesAtSource({ sourcePath: '/c/\u017c\u00f3\u0142te', languageCode: null }, channel, false),
    );
  });
});

describe('the pages of a path target (issue #3131)', () => {
  const [, prefixed] = ARRANGEMENTS[1]!;
  const target = (path: string, extra: { keepRemainder?: boolean } = {}) => ({ kind: 'path' as const, path, ...extra });

  it('is every language the storefront may choose, or the one the target or the rule names', () => {
    const codes = (path: string, languageCode: string | null = null) =>
      pagesAtTarget({ languageCode, target: target(path) }, prefixed, false)?.map((page) => `${page.languageCode} ${page.logicalPath}`);
    expect(codes('/c/x?a=1#top')).toEqual(['pl-PL /c/x', 'en-US /c/x']);
    expect(codes('/en/c/x')).toEqual(['en-US /c/x']);
    expect(codes('/c/x', 'en-US')).toEqual(['en-US /c/x']);
  });

  it('is not said for a home page, a capture, a kept rest, a file or a language the channel does not serve', () => {
    for (const path of ['/', '/en', '/c/$1', '/robots.txt', '/files/a.png']) {
      expect(pagesAtTarget({ languageCode: null, target: target(path) }, prefixed, false), path).toBeNull();
    }
    expect(pagesAtTarget({ languageCode: null, target: target('/c', { keepRemainder: true }) }, prefixed, false)).toBeNull();
    expect(pagesAtTarget({ languageCode: 'de-DE', target: target('/c/x') }, prefixed, false)).toBeNull();
    expect(pagesAtTarget({ languageCode: null, target: { kind: 'none' } }, prefixed, false)).toBeNull();
  });
});
