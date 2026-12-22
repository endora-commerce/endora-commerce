---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': minor
---

`urlRedirectRuleReadPort` gains `rulesAtSources(salesChannelId, items, exceptTarget?)`, which answers, for each address asked, the redirect rules that already sit at it. Spec 214 uses it to warn when a category URL key would land on an existing rule.

- `@endora-commerce/contracts`: the method on `UrlRedirectRuleReadPort`, and the `RuleAtSourceItem` and `RuleAtSource` types. `url_redirects` is the only module that implements the port.
- `@endora-commerce/mod-url-redirects`: the implementation. A rule is answered when it is enabled, matches exactly, is not bound to a query, sits on the channel or on all channels, and is in the item's language or has no language. An item with no language is answered by language-neutral rules only. Paths are compared the way the channel's redirect map compares them. Rules that target `exceptTarget` are left out. Each answer gives the rule id and whether the rule applies always or only when the address is not found; it never gives a source or a target. With `url_redirects` switched off, the port answers `MODULE_DISABLED`.
