---
"@endora-commerce/contracts": minor
---

The message format of every translatable string, and the shapes of operator-editable translations
(`specs/206-module-translation-overrides/`, WP-1). Additive; nothing is renamed or removed.

- New module `translation-messages`, pure and dependency-free: `parseMessage(text, { mode })` reads
  `{name}` placeholders and the closed tag set `<b>`, `<i>`, `<link>`, `<link:name>` into nodes,
  placeholders and a tag multiset (`mode: 'override'` refuses any other HTML-like token as
  `MARKUP_NOT_ALLOWED`); `validateOverride(input)` returns `{ errors, warnings }` with the codes
  `PLACEHOLDER_UNKNOWN`, `PLURAL_FORM_MISSING`, `PLURAL_FORM_UNEXPECTED`, `MARKUP_NOT_ALLOWED`,
  `TAG_MALFORMED`, `TAG_SET_MISMATCH`, `EMPTY`, `TOO_LONG`, `PLACEHOLDER_OMITTED`,
  `LONGER_THAN_DEFAULT`, `LINE_BREAK_ADDED`; `requiredCategories(language)`,
  `pluralCategoryOf`, `selectForm`, `splitPluralKey`, `isPluralGroup`, `pluralGroupsOf`,
  `isSourcePluralGroup(bundle, base)`, `translationShapeOf` (a key is a plural group when its English source has `.other` and at least
  one other category; a lone `.other` is a message; `validateOverride` applies the same rule to its
  English reference) and
  `resolvePluralGroup(chain, lookup, count)`, which falls back between languages as a whole group
  and selects with the answering language's rules; `renderPlain`, `renderHtml` (writes
  `<strong>`, `<em>`, `<a>` itself, escapes every text, value and address), `renderMessageNodes`
  for element renderers, and `formatPlain`.
- New module `translation-overrides`: Zod schemas for the translations editor
  (`ListTranslationsQuerySchema`, `ListTranslationsResponseSchema`, `GetTranslationEntry*`,
  `PutTranslationOverride*`, `DeleteTranslationOverrideBodySchema`,
  `ReviewTranslationOverrideBodySchema`, `DeleteTranslationOrphanBodySchema`,
  `TranslationSummaryResponseSchema`, `ListTranslationLanguagesResponseSchema`), the storefront
  delivery (`StorefrontTranslationOverrides*`, `StorefrontCatalogueResponseSchema`,
  `RefreshStorefrontCatalogueResponseSchema`), CSV (`TRANSLATION_CSV_COLUMNS`,
  `ImportTranslations*`), `TranslationOverrideInvalidDetailsSchema`, and the
  `TRANSLATIONS_CHANGED_EVENT` (`'i18n.translations.changed'`) payload.
- `TranslationLanguageSchema` (a lower-case primary subtag, `/^[a-z]{2,3}$/`) and
  `translationLanguageOf(tag)` (`'de-AT'` → `'de'`, `null` when there is none) join
  `platform-language`; `SupportedLanguageSchema` is unchanged.
- `ModuleI18nManifestSchema` gains an optional `overridesDir`. The platform does not read it yet.
