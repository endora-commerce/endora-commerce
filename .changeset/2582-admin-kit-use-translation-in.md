---
"@endora-commerce/admin-kit": minor
---

`@endora-commerce/admin-kit/i18n` exports `useTranslationIn(scope, language)` and its return type
`TranslateIn`: a module's wording in a language other than the administrator's, such as the
language of the layout a document canvas edits. `language` is read as its primary subtag (`de-DE`
→ `de`). That language's bundle is fetched once per session and shared by every caller; English
answers while it loads, when it cannot be read and for a key it lacks, and the `scope.key`
placeholder is the last answer. `t.plural(key, count, params?)` answers a counted sentence from
the plural group `key.<category>`.
