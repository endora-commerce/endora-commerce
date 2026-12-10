---
"@endora-commerce/mod-i18n": minor
"@endora-commerce/contracts": minor
---

The storefront surface of the translations editor (`specs/206-module-translation-overrides/`, WP-7).

- `_i18n` reads the storefront's message catalogue from the running storefront
  (`<STOREFRONT_BASE_URL>/api/i18n/catalogue`, with `If-None-Match` and a timeout) and keeps a copy in
  the new platform-global table `translation_catalogue_snapshots`, so the editor keeps working while
  the storefront is unreachable. Storefront locale tags map to translation languages by primary
  subtag.
- The editor routes accept `surface=storefront` (namespace `storefront`): list, entry, summary and
  the five override Commands. The list reply carries `storefrontCatalogue: { fetchedAt, reachable }`
  for that surface; the summary counts both surfaces. Storefront overrides are re-classified when the
  catalogue changes, and left as stored until it was read once.
- `POST /api/v1/admin/i18n/translations/storefront-catalogue/refresh` (`translations:write`) reads the
  catalogue now, or answers 502 `STOREFRONT_CATALOGUE_UNAVAILABLE` with the stored copy kept. It is
  logged, not audited: it refreshes cached data.
- New public route `GET /api/v1/i18n/storefront-overrides?language=` — the operator's storefront wording
  of one language on the channel the request resolves (overlay files, instance overrides, channel
  overrides; plural groups as `key.<category>`), and nothing else. `ETag` with weak `If-None-Match`,
  `Cache-Control: public, max-age=60`; a language that is not enabled answers no entries. No channel
  access check applies (`salesChannelAccess: 'open'`): any caller can name any active channel and read
  its storefront wording, which is not protected content — do not put confidential information into
  storefront translation overrides.
- Every storefront write posts `i18n:storefront:<language>` (instance) or
  `i18n:storefront:<language>:<channel code>` (channel) through `StorefrontRevalidator`.
- `@endora-commerce/contracts`: `ERROR_CODES.STOREFRONT_CATALOGUE_UNAVAILABLE` is new, and
  `ListTranslationsResponseSchema` gains the optional `storefrontCatalogue`. Additive.
