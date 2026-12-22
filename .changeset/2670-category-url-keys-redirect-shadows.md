---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-import-export': minor
---

Issue #2670 — a category URL key whose new address is where a URL redirects rule starts is asked about or reported, while the URL redirects module is on.

- **`@endora-commerce/mod-catalog`**: before a category key write, catalog asks `urlRedirectRuleReadPort.rulesAtSources` which enabled exact-address rules start at the addresses the write gives the category (a new key at its scope, a new Global key on every channel), on that channel or on all channels, in that language or in none, leaving out rules that lead to the category itself. The admin `POST` and `PATCH …/catalog/categories` refuse such a write with `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT`, `details.shadows[]` listing `{ channelId, languageCode, key, path, ruleId, applies }`, and write nothing; the same request with the keys in `confirmRedirectShadows` saves, and its audit entry's after-state carries `confirmedRedirectShadows: [{ key, ruleIds }]`. `catalogCategoryCommandPort.setUrlKeys` writes the key and adds `warnings: [{ kind: 'shadows_redirect', ruleId, applies }]` to its outcome. The categories file writes the key and adds `{ kind: 'url_key_shadows_redirect', index, column, key, ruleIds }` to the report's `warnings`, asking once per sales channel for the whole file; in the file, a rule that leads to the row's own category is reported too. The category editor turns the refusal into a confirmation naming each address and whether its rule applies always or only when no page is found: Cancel saves nothing, Save anyway sends the request again with the keys confirmed. The manifest declares `urlRedirectRuleReadPort` as a `degrades-without` edge on `url_redirects`: while that module is off the port is not resolved, nothing is asked and nothing is reported. The error code `CATEGORY_URL_KEY_SHADOWS_REDIRECT` has an English and a Polish message.
- **`@endora-commerce/mod-import-export`**: a categories file that names its Global key column `urlKey` reads that column in a redirect warning too.
- **`@endora-commerce/contracts`**: `ERROR_CODES.CATEGORY_URL_KEY_SHADOWS_REDIRECT`.

**Behaviour change.** With URL redirects on, an admin category save whose new key lands on a redirect rule's address answers `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT` until it is sent again with `confirmRedirectShadows`. An API client that saves category keys should read `details.shadows` and confirm, or choose another key.
