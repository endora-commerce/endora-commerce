import { describe, expect, it } from 'vitest';
import {
  channelUrlLanguageAliases,
  channelUrlLanguages,
  matchRedirect,
  storefrontPagePath,
  type RedirectRequest,
  type RuleAtSourceItem,
} from '@endora-commerce/contracts';
import { compileChannel, type CompilerChannel, type CompilerRule, type CompilerSources } from './compiler.js';
import { hopLanguages } from './hop-language.js';
import { matchRulesAtSources, type RuleAtSourceRow } from './rules-at-sources.js';

/**
 * `urlRedirectRuleReadPort.rulesAtSources` answers a rule for an item **if and only if** the
 * channel's compiled map, matched as the storefront matches the item's page, answers that rule:
 * the request is the item's browser path (`storefrontPagePath`), parsed for its language as the
 * storefront parses it (`hopLanguages`, the backend's mirror of `parseLocalePath`). Exact rules
 * not bound to a query, each compiled alone, over every prefix arrangement a channel can have.
 */

const CHANNEL = '00000000-0000-4000-8000-0000000000c1';

const NO_SOURCES: CompilerSources = { list: () => [], lookup: () => null };

interface Arrangement {
  readonly name: string;
  readonly channel: CompilerChannel;
}

function channel(overrides: Partial<CompilerChannel>): CompilerChannel {
  return {
    id: CHANNEL,
    active: true,
    anonymousAccess: true,
    defaultLanguage: 'pl-PL',
    prefixDefaultLanguage: false,
    languages: ['pl-PL', 'en-US'],
    caseSensitive: false,
    notFoundLog: false,
    ...overrides,
  };
}

const ARRANGEMENTS: readonly Arrangement[] = [
  { name: 'default unprefixed', channel: channel({}) },
  { name: 'default unprefixed, case-sensitive', channel: channel({ caseSensitive: true }) },
  { name: 'default prefixed', channel: channel({ prefixDefaultLanguage: true }) },
  { name: 'default prefixed, case-sensitive', channel: channel({ prefixDefaultLanguage: true, caseSensitive: true }) },
  { name: 'two English variants', channel: channel({ languages: ['pl-PL', 'en-US', 'en-GB'] }) },
  {
    name: 'two English variants, a variant the prefixed default',
    channel: channel({ languages: ['en-US', 'en-GB', 'pl-PL'], defaultLanguage: 'en-US', prefixDefaultLanguage: true }),
  },
  { name: 'two English variants, case-sensitive', channel: channel({ languages: ['pl-PL', 'en-US', 'en-GB'], caseSensitive: true }) },
];

const PREFIXES = ['', '/pl', '/en', '/en-us', '/en-gb', '/EN', '/de'];
const LOGICAL_PATHS = ['/c/cordless', '/c/Cordless', '/'];
const RULE_LANGUAGES: readonly (string | null)[] = [null, 'pl-PL', 'en-US', 'en-GB', 'de-DE'];

/** Every rule shape: each source under each prefix, with no language and in each language. */
function generatedRules(): RuleAtSourceRow[] {
  const out: RuleAtSourceRow[] = [];
  let seq = 0;
  for (const prefix of PREFIXES) {
    for (const logical of LOGICAL_PATHS) {
      const sourcePath = logical === '/' ? (prefix === '' ? '/' : prefix) : `${prefix}${logical}`;
      for (const languageCode of RULE_LANGUAGES) {
        seq += 1;
        out.push({
          id: `00000000-0000-4000-9000-${String(seq).padStart(12, '0')}`,
          salesChannelId: CHANNEL,
          languageCode,
          matchType: 'exact',
          sourcePath,
          sourcePathFolded: sourcePath.toLowerCase(),
          queryHandling: 'ignore',
          sourceQuery: null,
          enabled: true,
          applies: 'always',
          targetEntityType: null,
          targetEntityId: null,
        });
      }
    }
  }
  return out;
}

function compilerRule(row: RuleAtSourceRow): CompilerRule {
  return {
    id: row.id,
    salesChannelId: row.salesChannelId,
    languageCode: row.languageCode,
    matchType: row.matchType,
    sourcePath: row.sourcePath,
    sourcePathFolded: row.sourcePathFolded,
    sourceQuery: null,
    queryHandling: row.queryHandling,
    applies: row.applies,
    statusCode: 301,
    targetKind: 'path',
    targetPath: '/parity-target',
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

/** The storefront's request for an item's page: its browser path, parsed for its language. */
function requestFor(item: RuleAtSourceItem, ch: CompilerChannel): RedirectRequest {
  if (item.languageCode === null) return { rawPath: item.logicalPath, search: '', language: null };
  const rawPath = storefrontPagePath({ path: item.logicalPath, languageCode: item.languageCode, channel: ch });
  const language = hopLanguages(rawPath, { urlLanguages: channelUrlLanguages(ch), aliases: channelUrlLanguageAliases(ch) })[0] ?? null;
  // The parse gives the page back: the item's language and logical path.
  expect(language?.code).toBe(item.languageCode);
  expect(language?.logicalPath).toBe(item.logicalPath);
  return { rawPath, search: '', language };
}

describe('rulesAtSources answers exactly the rules the compiled map answers at the page', () => {
  const rows = generatedRules();

  for (const { name, channel: ch } of ARRANGEMENTS) {
    it(name, async () => {
      const items: RuleAtSourceItem[] = [];
      for (const languageCode of [null, ...ch.languages]) {
        for (const logicalPath of LOGICAL_PATHS) items.push({ languageCode, logicalPath });
      }
      const answered = matchRulesAtSources(rows, { salesChannelId: ch.id, caseSensitive: ch.caseSensitive, urlFacts: ch }, items);
      const requests = items.map((item) => requestFor(item, ch));

      const disagreements: string[] = [];
      let matches = 0;
      for (const row of rows) {
        const { publicMap } = await compileChannel({ channel: ch, rules: [compilerRule(row)], allowedHosts: [], ownHosts: [], sources: NO_SOURCES, previous: null });
        items.forEach((item, i) => {
          const byMap = matchRedirect(publicMap, requests[i]!)?.ruleId === row.id;
          const byRead = answered[i]!.some((r) => r.ruleId === row.id);
          if (byMap) matches += 1;
          if (byMap !== byRead) {
            disagreements.push(`rule ${row.languageCode ?? '-'} ${row.sourcePath} / item ${item.languageCode ?? '-'} ${item.logicalPath}: map ${byMap}, read ${byRead}`);
          }
        });
      }
      expect(disagreements).toEqual([]);
      // Not vacuous: the map answers some of the pairs.
      expect(matches).toBeGreaterThan(0);
    });
  }
});
