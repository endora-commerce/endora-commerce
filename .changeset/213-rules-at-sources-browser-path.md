---
'@endora-commerce/mod-url-redirects': patch
'@endora-commerce/contracts': patch
---

`urlRedirectRuleReadPort.rulesAtSources` now compares a rule with no language against the item's page path in the browser, which is where the storefront matches such a rule. A rule with a language is still compared against the item's logical path.

- `@endora-commerce/mod-url-redirects`: for an item asked in a language, a rule with no language is answered when its source is that page's path in the browser. That path is the logical path under the language's prefix where the channel prefixes that language, and the logical path itself for an unprefixed default language. Take a channel that serves Polish unprefixed and English under `/en`, and an item (`en-US`, `/c/cordless`). A rule with no language at `/en/c/cordless` is now answered for that item. A rule with no language at `/c/cordless` is answered only for the Polish item (`pl-PL`, `/c/cordless`). An item with no language is compared as given. An item in a language the channel does not serve is answered by rules in its language only.
- `@endora-commerce/contracts`: the doc comment of `UrlRedirectRuleReadPort.rulesAtSources` states which path each kind of rule is compared against. No type changes.
