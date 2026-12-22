---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': minor
---

A URL redirect rule with no language and a source without a language prefix, on a sales channel whose default language has a prefix, now gets the warning `LAZY_RULE_BEHIND_LANGUAGE_REDIRECT` when it can only apply where no page is found: on a closed channel, or when its entity target is visible to only some buyers or has no address there. The storefront sends such an address on to its language first, so the rule never applies. `POST /api/v1/admin/url-redirects/rules/validate` and an import dry run answer the warning with `details.salesChannelId`, `details.prefixedSource` (the source under the default language's prefix) and `details.languageCode` (the language a language rule would take). The rule form and the import report show the sentence with both. Saving the rule still succeeds.

`URL_REDIRECT_WARNING_CODES` in `@endora-commerce/contracts` gains `LAZY_RULE_BEHIND_LANGUAGE_REDIRECT`. A warning's sentence in the rule form and in the import report now fills its `{name}` placeholders from the warning's details.
