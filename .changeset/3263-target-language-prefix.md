---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': minor
---

A redirect rule for one language whose target path already carries a language prefix, such as `/en/c/tools` in an English rule, now gets the warning `TARGET_REPEATS_LANGUAGE_PREFIX`, in the rule form and in an import. The storefront adds the prefix itself, so such a rule leads to `/en/en/c/tools`. The warning names the path to write; the rule is still accepted. `URL_REDIRECT_WARNING_CODES` gains the code, with `salesChannelId`, `targetPath` and `languageCode` in its `details`.
