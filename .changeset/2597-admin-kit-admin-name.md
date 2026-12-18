---
"@endora-commerce/admin-kit": minor
---

Admin screens name records in the admin language, any enabled one, not only English or Polish.

- New `useAdminName()` in `@endora-commerce/admin-kit/lib` returns `(texts, fallback, recordDefault?) => string`. It picks a per-language name (a category's, a product's, a sales channel's) in the admin language from the translation context. The order is the exact tag, a tag of the same primary language (`de` finds `de-DE`), the record's default, English, then any non-empty name, then `fallback` (a slug or code). A plain string is returned as it is.
- New `preferredContentLanguage(codes, adminLanguage)` in `@endora-commerce/admin-kit/lib` returns the first code whose primary subtag is the admin language's, else the first code, else `null`. Use it to choose the language tab a per-language editor opens on.
- `SalesChannelPicker`, `CategorySelect`, `CategoryTreePicker` and `ScopePicker` name their records with `useAdminName()`. `ScopePicker` used to show the `en-US` name or the code whatever the admin language. `SalesChannelPicker` and `CategorySelect` now read the admin language from the translation context instead of `AppLanguageContext`. The admin sets both to the same language.
- `filterCategoryTree(nodes, query, locale)` matches on the name as `useAdminName()` picks it. Its third argument may be the admin language itself (`de`) as well as a tag.
- `adminLanguageToLocale` and `pickCategoryDisplayName` are deprecated. The first reads every admin language other than Polish as English. The second has no same-primary-language rung. Both still behave as before and will be removed in a later release. Use `useAdminName()` instead.
