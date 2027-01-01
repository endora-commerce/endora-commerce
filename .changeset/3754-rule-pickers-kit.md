---
"@endora-commerce/admin-kit": minor
"@endora-commerce/mod-i18n": patch
---

`useLookupOptions` holds the options of a picker whose list is longer than one page: the first page, what a search on the server finds, and the chosen values by id. `RuleBuilder` takes `fieldSearches`, and `MultiSelect` takes `onSearchChange` and `searchState`, to search such a list (#3754).
