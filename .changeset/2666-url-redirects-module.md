---
"@endora-commerce/mod-url-redirects": minor
"@endora-commerce/contracts": minor
"@endora-commerce/admin-kit": patch
---

New module `@endora-commerce/mod-url-redirects` (module id `url_redirects`, on by default): redirect
rules per sales channel and language — exact, prefix and segment-pattern sources, statuses 301, 302,
307, 308 and 410, and targets that are a storefront path, an allowed `https://` address or an entity
(`kind: 'entity'`, resolved through the `urlAddressSourceRegistry` other modules contribute to). This
release ships the rules themselves: the admin API under `/api/v1/admin/url-redirects/rules` with its
validation and check-url endpoints, the `url_redirect.create`, `.update`, `.delete` and `.bulk_update` Commands, the
`url_redirects:read` and `url_redirects:write` permissions, four command-palette actions and the
module's settings. A source that looks like a regular expression is refused with
`URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED`; patterns use `*` and a trailing `**`.

`@endora-commerce/contracts` adds `url-redirects.ts` (the admin API, CSV row, compiled map and lazy
resolve schemas, the `UrlRedirectMapPort`, `UrlRedirectRuleReadPort` and `UrlRedirectRuleCommandPort`
ports, the `url_redirects.rules.changed.v1` and `url_redirects.map.compiled.v1` events and the
`UrlAddressSource` contribution shape), the pure matcher `@endora-commerce/contracts/url-redirect-matcher`
(`matchRedirect`, `normalizeRequestPath`, `normalizeSource`, `validateTarget`, `trailingSlashRedirect`,
`notFoundPathAdmissible`, `looksLikeRegex`, `looksLikeSecretSegment`), the `URL_REDIRECT_*` error
codes, and `'Signpost'` in `KnownIconNameSchema`; `@endora-commerce/admin-kit` draws it.
