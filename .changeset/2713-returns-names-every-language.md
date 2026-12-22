---
'@endora-commerce/mod-returns': patch
---

Issue #2713: the returns status, reason and clause editors offer every language enabled on the Languages screen, not only English and Polish.

- A return status's name and a return reason's label have one field per enabled language, plus any other language the record already stores. One is enough. The status's default name is the English one, or else the first offered language that has one. A save keeps every stored language.
- The clause editor has a tab per enabled language, after the default language (`en`), plus any other language the clause holds.
- The *Missing* badge in the status, reason and clause lists counts the enabled languages and names them in the admin's language.
- Bundle keys: `statusConfig.field.nameEn` / `namePl` become `statusConfig.field.nameIn`, and `reasons.field.labelEn` / `labelPl` become `reasons.field.labelIn`. `names.language.en` / `.pl` are removed. The validation messages and the field hints no longer name English and Polish.
- `NameDraft` is `Record<string, string>`. `primaryName(draft, order?)` and `missingLanguages(names, languages)` take the offered languages.
