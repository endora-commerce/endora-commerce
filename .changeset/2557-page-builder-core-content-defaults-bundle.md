---
"@endora-commerce/page-builder-core": minor
---

The content the page builder seeds into a document (the read-more summary, the latest posts' read-more label) can come from the `core` bundle of the content language, so every language enabled on the Languages screen gets its own text, overrides included. The en/pl table `PAGE_BUILDER_CONTENT_DEFAULTS` stays the answer wherever no lookup is given.

- `PageBuilderContentLocaleProvider` takes an optional `contentDefault` lookup; `useContentDefault()` returns it when given, the table otherwise.
- `withContentDefaultProps(config, locale, map, contentDefault?)` takes the same lookup as an optional fourth argument.
- New `contentDefaultBundleKey(key)` names a default's `core` key (`pageBuilder.contentDefaults.<key>`), and `contentDefaultsFromBundle(translate, locale)` builds the lookup from a translator of the `core` bundle, falling back to the table for a key it does not answer. `coreBundleAnswer(translate, key)` reads one key, `null` for an empty text or the `core.<key>` placeholder.

An admin host reads the bundle with `const t = useTranslationIn('core', locale)` and passes `t.ready ? contentDefaultsFromBundle(t, locale) : undefined`. Existing callers are unchanged.
