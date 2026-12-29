// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { SUPPORTED_LANGUAGES } from '@endora-commerce/contracts/platform-language';
import coreEn from '../../../modules/_i18n/i18n/en.json' with { type: 'json' };
import corePl from '../../../modules/_i18n/i18n/pl.json' with { type: 'json' };
import {
  PAGE_BUILDER_CONTENT_DEFAULTS,
  contentDefaultBundleKey,
  contentDefaultFor,
  contentDefaultsFromBundle,
  contentDefaultsIn,
  withContentDefaultProps,
  type PageBuilderContentDefaultKey,
} from './content-defaults-table.js';
import { plainTextToInlineRichText } from '@endora-commerce/contracts';
import { PageBuilderContentLocaleProvider, useContentDefault, useContentLocale } from './content-defaults.js';

/**
 * Issue #1684 (UX audit, follow-up to #1680) — the content the page builder
 * inserts into a document (the read-more passage's summary) is written in the
 * **content locale being edited**, not in the operator's admin language and
 * not always in English. The host says which locale that is through
 * {@link PageBuilderContentLocaleProvider}.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

function Probe({ name }: { name: PageBuilderContentDefaultKey }): ReactElement {
  const contentDefault = useContentDefault();
  return <output>{contentDefault(name)}</output>;
}

function read(node: ReactElement): string {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host.textContent ?? '';
}

describe('page-builder content defaults (#1684)', () => {
  it('every shipped language carries every default, and no other', () => {
    expect(Object.keys(PAGE_BUILDER_CONTENT_DEFAULTS).sort()).toEqual([...SUPPORTED_LANGUAGES].sort());
    const keys = Object.keys(PAGE_BUILDER_CONTENT_DEFAULTS.en).sort();
    for (const language of SUPPORTED_LANGUAGES) {
      expect(Object.keys(PAGE_BUILDER_CONTENT_DEFAULTS[language]).sort()).toEqual(keys);
      for (const value of Object.values(PAGE_BUILDER_CONTENT_DEFAULTS[language])) expect(value.trim()).not.toBe('');
    }
  });

  it.each([
    ['pl', 'Czytaj więcej'],
    ['pl-PL', 'Czytaj więcej'],
    ['PL_pl', 'Czytaj więcej'],
    ['en', 'Read more'],
    ['en-US', 'Read more'],
    // A content language the platform ships no defaults for falls back to English.
    ['de-DE', 'Read more'],
    ['', 'Read more'],
    [null, 'Read more'],
  ])('the read-more summary for the content locale %j is %j', (locale, expected) => {
    expect(contentDefaultFor(locale, 'readMore.summary')).toBe(expected);
    expect(read(<PageBuilderContentLocaleProvider locale={locale}><Probe name="readMore.summary" /></PageBuilderContentLocaleProvider>)).toBe(expected);
  });

  it('answers English outside a provider, so a host that names no locale keeps today\'s content', () => {
    expect(read(<Probe name="readMore.summary" />)).toBe('Read more');
  });

  it('the latest-posts read-more label has a default in each language', () => {
    expect(contentDefaultFor('pl-PL', 'latestPosts.readMoreLabel')).toBe('Czytaj więcej');
    expect(contentDefaultFor('en-US', 'latestPosts.readMoreLabel')).toBe('Read more');
  });
});

describe('withContentDefaultProps (#1684)', () => {
  const config = {
    components: {
      'blog.LatestPosts': { render: () => null, defaultProps: { readMoreLabel: 'Read more', limit: 6 } },
      'cms.Text': { render: () => null, defaultProps: { text: 'Text' } },
    },
  };
  const map = { 'blog.LatestPosts': { readMoreLabel: 'latestPosts.readMoreLabel' } } as const;

  it('seeds the mapped default props of a block in the content locale, and leaves the rest', () => {
    const localized = withContentDefaultProps(config, 'pl-PL', map);
    expect(localized.components['blog.LatestPosts'].defaultProps).toEqual({ readMoreLabel: 'Czytaj więcej', limit: 6 });
    expect(localized.components['cms.Text']).toBe(config.components['cms.Text']);
    // The input config is not changed.
    expect(config.components['blog.LatestPosts'].defaultProps.readMoreLabel).toBe('Read more');
  });

  it('keeps a default that is inline rich text one (#3198)', () => {
    const heading = { components: { 'cms.Heading': { defaultProps: { text: plainTextToInlineRichText('Section heading') } } } };
    const localized = withContentDefaultProps(heading, 'pl', { 'cms.Heading': { text: 'heading.text' } });
    expect(localized.components['cms.Heading'].defaultProps.text).toEqual(plainTextToInlineRichText('Nagłówek sekcji'));
  });

  it('ignores a mapped block the config does not offer', () => {
    const localized = withContentDefaultProps({ components: {} }, 'pl', map);
    expect(localized.components).toEqual({});
  });
});

/**
 * Issue #1684, section presets — a module that seeds more content than this
 * table holds (the cms section presets' placeholder copy) keeps its own
 * per-language table and reads its row through the same lookup, in the content
 * locale the provider names.
 */
describe('contentDefaultsIn and useContentLocale (#1684)', () => {
  const table = { en: { greeting: 'Hello' }, pl: { greeting: 'Cześć' } } as const;

  it.each([
    ['pl-PL', 'Cześć'],
    ['en', 'Hello'],
    // A language with no row is English, never another language.
    ['de', 'Hello'],
    [null, 'Hello'],
  ])('answers the row of the content locale %j', (locale, expected) => {
    expect(contentDefaultsIn(table, locale).greeting).toBe(expected);
  });

  it('is the lookup the page builder\'s own defaults go through', () => {
    expect(contentDefaultsIn(PAGE_BUILDER_CONTENT_DEFAULTS, 'pl')['readMore.summary']).toBe(
      contentDefaultFor('pl', 'readMore.summary'),
    );
  });

  function LocaleProbe(): ReactElement {
    return <output>{useContentLocale() ?? '(none)'}</output>;
  }

  it('reads the locale the provider names, and none outside one', () => {
    expect(read(<PageBuilderContentLocaleProvider locale="pl-PL"><LocaleProbe /></PageBuilderContentLocaleProvider>)).toBe('pl-PL');
    act(() => root?.unmount());
    expect(read(<LocaleProbe />)).toBe('(none)');
  });
});

/**
 * Issue #2557 — a content language other than English and Polish is enabled
 * on the Languages screen, and its texts live in the `core` bundle
 * (`packages/modules/_i18n/i18n/`), overrides included. The editor host reads
 * that bundle in the content language and hands the page builder a lookup;
 * the per-language table stays the answer until the bundle is read, and for a
 * key the bundle does not answer.
 */
describe('content defaults from the core bundle (#2557)', () => {
  const core = { en: coreEn as Record<string, string>, pl: corePl as Record<string, string> };

  it('names each default under pageBuilder.contentDefaults in the core bundle', () => {
    expect(contentDefaultBundleKey('readMore.summary')).toBe('pageBuilder.contentDefaults.readMore.summary');
  });

  it.each(SUPPORTED_LANGUAGES)('the shipped %s core bundle holds every default, equal to the table', (language) => {
    for (const [key, value] of Object.entries(PAGE_BUILDER_CONTENT_DEFAULTS[language])) {
      expect(core[language][contentDefaultBundleKey(key)], key).toBe(value);
    }
  });

  it('answers what the bundle answers in the content language', () => {
    const german: Record<string, string> = { 'pageBuilder.contentDefaults.readMore.summary': 'Weiterlesen' };
    const contentDefault = contentDefaultsFromBundle((key) => german[key] ?? `core.${key}`, 'de-DE');
    expect(contentDefault('readMore.summary')).toBe('Weiterlesen');
  });

  it('answers the table for a key the bundle leaves as its placeholder, or empty', () => {
    expect(contentDefaultsFromBundle((key) => `core.${key}`, 'pl-PL')('readMore.summary')).toBe('Czytaj więcej');
    expect(contentDefaultsFromBundle(() => '', 'de-DE')('latestPosts.readMoreLabel')).toBe('Read more');
  });

  it('the provider\'s lookup is what the builder seeds; without one, the table', () => {
    const german = (): string => 'Weiterlesen';
    expect(
      read(
        <PageBuilderContentLocaleProvider locale="de-DE" contentDefault={german}>
          <Probe name="readMore.summary" />
        </PageBuilderContentLocaleProvider>,
      ),
    ).toBe('Weiterlesen');
    act(() => root?.unmount());
    expect(
      read(
        <PageBuilderContentLocaleProvider locale="pl-PL" contentDefault={undefined}>
          <Probe name="readMore.summary" />
        </PageBuilderContentLocaleProvider>,
      ),
    ).toBe('Czytaj więcej');
  });

  it('withContentDefaultProps seeds a block\'s defaults through the lookup it is given', () => {
    const config = {
      components: { 'blog.LatestPosts': { render: () => null, defaultProps: { readMoreLabel: 'Read more' } } },
    };
    const map = { 'blog.LatestPosts': { readMoreLabel: 'latestPosts.readMoreLabel' } } as const;
    const localized = withContentDefaultProps(config, 'de-DE', map, () => 'Weiterlesen');
    expect(localized.components['blog.LatestPosts'].defaultProps).toEqual({ readMoreLabel: 'Weiterlesen' });
    expect(withContentDefaultProps(config, 'pl', map, undefined).components['blog.LatestPosts'].defaultProps).toEqual({
      readMoreLabel: 'Czytaj więcej',
    });
  });
});
