import { plainTextToInlineRichText } from '@endora-commerce/contracts';
import { supportedLanguageOf, type SupportedLanguage } from '@endora-commerce/contracts/platform-language';

/**
 * The content the page builder itself seeds into a document — the read-more
 * passage's summary, and a block's copy-carrying default props such as the
 * latest posts' read-more label (issue #1684).
 *
 * This is **content**, not the controls' copy: it is saved with the page and
 * printed on the storefront as stored, so it is written in the **content
 * locale being edited**, never in the operator's admin language — that is
 * `useFieldText`'s job, and the two differ whenever a Polish operator
 * edits an English page. It is therefore not read from an admin bundle
 * (which holds only the admin's own language) but from this per-language
 * table, one entry per shipped language (`SupportedLanguage`), so adding a
 * language without its defaults does not compile. A content locale the
 * platform ships no defaults for gets the English.
 *
 * Issue #2557: every language enabled on the Languages screen is a content
 * language, so the same texts are also in the `core` bundle
 * (`packages/modules/_i18n/i18n/`, under {@link contentDefaultBundleKey}),
 * where an operator can translate or override them. The admin editor reads
 * that bundle in the content language and hands the page builder a lookup
 * ({@link contentDefaultsFromBundle}); this table answers until the bundle is
 * read, when it cannot be, and wherever no editor host is (a server render).
 */
export const PAGE_BUILDER_CONTENT_DEFAULTS = {
  en: {
    'readMore.summary': 'Read more',
    'latestPosts.readMoreLabel': 'Read more',
    'heading.text': 'Section heading',
  },
  pl: {
    'readMore.summary': 'Czytaj więcej',
    'latestPosts.readMoreLabel': 'Czytaj więcej',
    'heading.text': 'Nagłówek sekcji',
  },
} as const satisfies Record<SupportedLanguage, Record<string, string>>;

export type PageBuilderContentDefaultKey = keyof (typeof PAGE_BUILDER_CONTENT_DEFAULTS)['en'];

/** Looks one content default up in the content locale the host names. */
export type ContentDefault = (key: PageBuilderContentDefaultKey) => string;

/** The `core` bundle key holding the content default `key` (a section preset's copy included). */
export function contentDefaultBundleKey(key: string): string {
  return `pageBuilder.contentDefaults.${key}`;
}

/**
 * What the `core` bundle's `translate` answers for `bundleKey`, or `null` when
 * it does not answer: an empty text, or the `core.<key>` placeholder the admin
 * translator returns for a key no bundle has.
 */
export function coreBundleAnswer(translate: (key: string) => string, bundleKey: string): string | null {
  const text = translate(bundleKey);
  return text && text !== `core.${bundleKey}` ? text : null;
}

/**
 * The content defaults read through `translate`, the `core` bundle in the
 * content `locale` (issue #2557); the table's row for `locale` answers a key
 * the bundle does not.
 */
export function contentDefaultsFromBundle(
  translate: (key: string) => string,
  locale: string | null | undefined,
): ContentDefault {
  return (key) => coreBundleAnswer(translate, contentDefaultBundleKey(key)) ?? contentDefaultFor(locale, key);
}

/**
 * The row of a per-language content-defaults `table` for the BCP-47 `locale`
 * (`pl-PL`, `pl`) — the English row for a language the platform ships no row
 * for, never the admin's. The one lookup every content default goes through:
 * this file's own table, and a module's table of the content it seeds (the
 * cms section presets' placeholder copy).
 */
export function contentDefaultsIn<Table extends Readonly<Record<SupportedLanguage, unknown>>>(
  table: Table,
  locale: string | null | undefined,
): Table[SupportedLanguage] {
  return table[supportedLanguageOf(locale)];
}

/** The default `key` in the BCP-47 `locale` (`pl-PL`, `pl`), English when it has none. */
export function contentDefaultFor(locale: string | null | undefined, key: PageBuilderContentDefaultKey): string {
  const row: Record<PageBuilderContentDefaultKey, string> = contentDefaultsIn(PAGE_BUILDER_CONTENT_DEFAULTS, locale);
  return row[key];
}

/** Which default props of which block are content defaults: block name → prop → key. */
export type ContentDefaultPropsMap = Readonly<Record<string, Readonly<Record<string, PageBuilderContentDefaultKey>>>>;

/**
 * The config with each mapped block's default props seeded in the content
 * `locale` — what a block dropped from the drawer starts with. Puck reads
 * `defaultProps` outside React, so the host applies this to the config it
 * builds rather than through `PageBuilderContentLocaleProvider`. A
 * block the map names and the config does not offer is skipped; the input is
 * not changed. A prop whose English default is inline rich text stays one.
 * `contentDefault` is the host's lookup, the `core` bundle in
 * `locale` (issue #2557); without one, the table answers.
 */
export function withContentDefaultProps<C extends { components: Record<string, unknown> }>(
  config: C,
  locale: string | null | undefined,
  map: ContentDefaultPropsMap,
  contentDefault?: ContentDefault,
): C {
  const lookup: ContentDefault = contentDefault ?? ((key) => contentDefaultFor(locale, key));
  const components: Record<string, unknown> = { ...config.components };
  for (const [name, props] of Object.entries(map)) {
    const component = components[name] as { defaultProps?: Record<string, unknown> } | undefined;
    if (!component) continue;
    const defaults: Record<string, unknown> = { ...component.defaultProps };
    for (const [prop, key] of Object.entries(props)) {
      const rich = typeof defaults[prop] === 'object' && defaults[prop] !== null;
      defaults[prop] = rich ? plainTextToInlineRichText(lookup(key)) : lookup(key);
    }
    components[name] = { ...component, defaultProps: defaults };
  }
  return { ...config, components };
}
