---
"@endora-commerce/admin-kit": minor
---

The admin kit counts, formats and speaks any enabled translation language
(`specs/206-module-translation-overrides/`, WP-5). **Breaking** for code that reads the admin
language as `'en' | 'pl'`.

- `useTranslationContext()` gains `tPlural(scope, key, count, params?)`: the plural group
  `<key>.one` … `<key>.other` of the first language that has it — the reader's, then English — with
  the form selected by that language's rules, so a group is never mixed across languages. Whether
  `key` is a plural group is the English source's to say — `<key>.other` plus at least one other
  category; a lone `<key>.other` is a message, and `tPlural` answers the `scope.key` placeholder. `count` is
  offered as a placeholder; a `count` you pass wins. Replace
  ``t(`items.${new Intl.PluralRules(language).select(n)}`, { count: n })`` with
  `tPlural('<module>', 'items', n)`.
- `useTranslationContext()` gains `tRich(scope, key, { values, links })`, which returns React nodes:
  `<b>` → `<strong>`, `<i>` → `<em>`, `<link:name>` → `links[name](children)`. Values and text are
  React text nodes; nothing is rendered as HTML. A text that is not a valid message renders as plain
  text.
- A plain `t()` on a key whose text has formatting tags answers the words without the tags, and
  warns once in development.
- The admin language is a `TranslationLanguage` (`string`): `useTranslationContext().language`,
  `TranslationProvider`'s `language`, `AppLanguageContext`, `getBundles(language)` and
  `setPreferredLanguage(language)`. The session's `adminUser.preferredLanguage` is `string | null`.
  Code that switches on `'en'` / `'pl'` must handle any code, usually by falling back to English.
- New: `getTranslationLanguages()` (`GET /api/v1/admin/i18n/languages`), the pure `resolvePlural`,
  `resolveTemplate` and `renderRichText`, and the types `TranslationLanguage`,
  `TranslationLanguageEntry`, `ResolvePluralArgs`, `ResolveTemplateResult`, `RichLinkRenderer` and
  `RichTranslationOptions`.
- Deprecated: `SupportedAdminLanguage` (still `'en' | 'pl'`; use `TranslationLanguage`) and
  `interpolate` (use `t()`, `tPlural()`, `tRich()`, or `formatPlain` from
  `@endora-commerce/contracts`). `resolve` and `interpolate` now render through the shared message
  format: formatting tags are dropped and their text kept.
