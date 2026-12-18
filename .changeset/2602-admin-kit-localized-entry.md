---
"@endora-commerce/admin-kit": minor
---

New `pickLocalizedEntry(entries, language)` in `@endora-commerce/admin-kit/lib`. It returns the entry for `language` from a per-language map whose values are objects, such as a block's or template's Puck trees keyed by language tag. It applies `pickLocalized`'s order to the keys that hold an entry: the exact tag, a tag of the same primary language, `en-US`, `en`, then any entry. It answers `null` when there is none. `null`, `undefined` and non-object values are skipped. With no `language`, the order starts at `en-US`. The e-mail builder, the transactional e-mail editor and the CMS page builder use it to preview embedded blocks and templates in the language being edited.
