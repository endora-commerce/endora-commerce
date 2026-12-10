// The bundle rule of the message format (specs/206-module-translation-overrides/
// contracts/message-format.md § 2 and § 4, FR-036, FR-037; WP-1 T008), held over
// every bundle a module ships — core and every deployment's overlays.
//
// A plural group is a base key `K` whose English bundle has `K.other` and at
// least one other CLDR category (`K.one`, `K.few`, …); a lone `K.other` — an
// enum label such as `kind.other` — is an ordinary message. The rule:
//
// - no key is both a plain message and a group base (`K` and `K.one` + `K.other`);
// - no group is spelled the other way, `K_one` / `K_other` (contract § 2:
//   there is one spelling);
// - every shipped language of a key agrees on its tag multiset;
// - no default contains an HTML-like token that is not a valid tag.
//
// The override resolver, the editor and the validator all read a key's shape
// off its suffix, so a bundle breaking any of the first three rules is a key
// none of them can treat correctly; the last two are what lets an override be
// held to "exactly the default's tags".

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  parseMessage,
  pluralGroupsOf,
  SUPPORTED_LANGUAGES,
  tagMultisetsEqual,
  type TranslationBundleEntries,
} from '@endora-commerce/contracts';
import {
  REGISTERED_MANIFESTS,
  resolvedManifestEntries,
} from '../../../src/lifecycle/registered-manifests.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

type ManifestEntry = (typeof REGISTERED_MANIFESTS)[number];

/** Core manifests, then every deployment's overlay manifests not already in core. */
const ALL_MANIFESTS: readonly ManifestEntry[] = await (async () => {
  const appsDir = join(REPO_ROOT, 'backend/src/apps');
  const seen = new Set(REGISTERED_MANIFESTS.map((entry) => entry.filePath));
  const all: ManifestEntry[] = [...REGISTERED_MANIFESTS];
  for (const deployment of readdirSync(appsDir).sort()) {
    for (const entry of await resolvedManifestEntries({ DEPLOYMENT: deployment } as NodeJS.ProcessEnv)) {
      if (seen.has(entry.filePath)) continue;
      seen.add(entry.filePath);
      all.push(entry);
    }
  }
  return all;
})();

interface ModuleBundles {
  readonly moduleId: string;
  readonly byLanguage: ReadonlyMap<string, TranslationBundleEntries>;
}

/**
 * Every shipped bundle file, read straight off disk. The subject is the files
 * every module ships, not `_i18n`'s loader — which is why this file reads them
 * itself rather than through `loadModuleBundles` (`check-test-ownership`).
 */
const BUNDLES: readonly ModuleBundles[] = ALL_MANIFESTS.flatMap((entry) => {
  if (entry.manifest.i18n === undefined) return [];
  const dir = join(dirname(entry.filePath), entry.manifest.i18n.bundlesDir);
  const byLanguage = new Map<string, TranslationBundleEntries>();
  for (const language of SUPPORTED_LANGUAGES) {
    const file = join(dir, `${language}.json`);
    if (existsSync(file)) byLanguage.set(language, JSON.parse(readFileSync(file, 'utf8')) as TranslationBundleEntries);
  }
  return byLanguage.size === 0 ? [] : [{ moduleId: entry.manifest.id, byLanguage }];
});

/**
 * `K` present as a message in some language while the English source makes it
 * a group base — the group status is the source's, never a target language's.
 */
function messageAndGroupBase(bundles: readonly ModuleBundles[]): string[] {
  const found: string[] = [];
  for (const { moduleId, byLanguage } of bundles) {
    const english = byLanguage.get('en');
    if (english === undefined) continue;
    for (const base of pluralGroupsOf(english).keys()) {
      for (const [language, entries] of byLanguage) {
        if (Object.hasOwn(entries, base)) found.push(`${moduleId}/${language}: ${base}`);
      }
    }
  }
  return found;
}

/**
 * A group spelled `K_<category>` beside a `K_other` — the underscore spelling
 * `carts` used before spec 206. A lone `validation.too_few` is not one.
 */
function underscorePluralSpelling(bundles: readonly ModuleBundles[]): string[] {
  const found: string[] = [];
  for (const { moduleId, byLanguage } of bundles) {
    for (const [language, entries] of byLanguage) {
      for (const key of Object.keys(entries)) {
        const match = /^(.+)_(zero|one|two|few|many|other)$/.exec(key);
        if (match !== null && Object.hasOwn(entries, `${match[1]}_other`)) {
          found.push(`${moduleId}/${language}: ${key}`);
        }
      }
    }
  }
  return found;
}

/** A default carrying an HTML-like token that is not a valid tag, or unbalanced tags. */
function invalidTagTokens(bundles: readonly ModuleBundles[]): string[] {
  const found: string[] = [];
  for (const { moduleId, byLanguage } of bundles) {
    for (const [language, entries] of byLanguage) {
      for (const [key, text] of Object.entries(entries)) {
        const result = parseMessage(text, { mode: 'override' });
        if (!result.ok) found.push(`${moduleId}/${language}: ${key} — ${result.error.code}`);
      }
    }
  }
  return found;
}

/** A key whose shipped languages disagree on the tag multiset. */
function disagreeingTagSets(bundles: readonly ModuleBundles[]): string[] {
  const found: string[] = [];
  for (const { moduleId, byLanguage } of bundles) {
    const languages = [...byLanguage.keys()].sort();
    const keys = new Set(languages.flatMap((language) => Object.keys(byLanguage.get(language)!)));
    for (const key of keys) {
      let first: { language: string; tags: ReadonlyMap<string, number> } | undefined;
      for (const language of languages) {
        const text = byLanguage.get(language)![key];
        if (text === undefined) continue;
        const result = parseMessage(text);
        if (!result.ok) continue; // reported by invalidTagTokens
        if (first === undefined) {
          first = { language, tags: result.message.tags };
        } else if (!tagMultisetsEqual(first.tags, result.message.tags)) {
          found.push(`${moduleId}: ${key} (${first.language} ≠ ${language})`);
        }
      }
    }
  }
  return found;
}

const fixture = (entriesByLanguage: Record<string, TranslationBundleEntries>): ModuleBundles[] => [
  { moduleId: 'fixture', byLanguage: new Map(Object.entries(entriesByLanguage)) },
];

describe('bundle message format — the derivations see a defect (red proofs)', () => {
  it('a key that is both a message and a group base', () => {
    expect(messageAndGroupBase(fixture({ en: { a: 'x', 'a.one': '1', 'a.other': 'n' } }))).toEqual(['fixture/en: a']);
  });

  it('a message beside a group base in a target language only', () => {
    expect(
      messageAndGroupBase(fixture({ en: { 'a.one': '1', 'a.other': 'n' }, pl: { a: 'x', 'a.one': '1', 'a.other': 'n' } })),
    ).toEqual(['fixture/pl: a']);
  });

  it('but not a lone .other or a lone category: those are messages', () => {
    expect(
      messageAndGroupBase(
        fixture({ en: { kind: 'Kind', 'kind.other': 'Other', scope: 'Scope', 'scope.one': 'One address', 'scope.all': 'All' } }),
      ),
    ).toEqual([]);
  });

  it('a group in the underscore spelling', () => {
    expect(
      underscorePluralSpelling(fixture({ en: { a_one: '1', a_other: 'n', 'validation.too_few': 'x' } })),
    ).toEqual(['fixture/en: a_one', 'fixture/en: a_other']);
  });

  it('an invalid tag token and unbalanced tags', () => {
    expect(invalidTagTokens(fixture({ en: { a: '<div>x</div>', b: '<b>x', c: 'a < b', d: '<b>ok</b>' } }))).toEqual([
      'fixture/en: a — MARKUP_NOT_ALLOWED',
      'fixture/en: b — TAG_MALFORMED',
    ]);
  });

  it('languages disagreeing on the tag multiset', () => {
    expect(
      disagreeingTagSets(fixture({ en: { a: '<b>x</b> <i>y</i>', b: '<b>x</b>' }, pl: { a: '<i>y</i> <b>x</b>', b: 'x' } })),
    ).toEqual(['fixture: b (en ≠ pl)']);
  });
});

describe('bundle message format — every registered bundle', () => {
  it('reads a real population', () => {
    expect(BUNDLES.length).toBeGreaterThan(50);
    const carts = BUNDLES.find((bundle) => bundle.moduleId === 'carts');
    expect([...(carts?.byLanguage.keys() ?? [])].sort()).toEqual(['en', 'pl']);
  });

  it('no key is both a message and a plural group base', () => {
    expect(messageAndGroupBase(BUNDLES)).toEqual([]);
  });

  it('no plural group uses the underscore spelling', () => {
    expect(underscorePluralSpelling(BUNDLES)).toEqual([]);
  });

  it('no default contains an invalid tag token', () => {
    expect(invalidTagTokens(BUNDLES)).toEqual([]);
  });

  it('every shipped language of a key agrees on its tags', () => {
    expect(disagreeingTagSets(BUNDLES)).toEqual([]);
  });
});
