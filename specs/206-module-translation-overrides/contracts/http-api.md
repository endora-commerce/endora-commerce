# Contract: HTTP surface

Every request and response shape is a Zod schema in `packages/contracts/src/translation-overrides.ts`
(WP-1) before any route exists. Envelopes are the project-standard `{ data }` / error envelope.

## Admin — existing routes that change (WP-2) — **breaking**

| Route | Change |
| --- | --- |
| `GET /api/v1/admin/i18n/bundles?language=` | `language` becomes a `TranslationLanguage` validated against the enabled set (was the `en`\|`pl` enum); a disabled or unknown one answers 400 `VALIDATION_FAILED` as before. For a language no module ships, `bundles` holds only that language's overrides (layers 3–4); the SPA's English fallback bundle supplies the rest. Adds `ETag` = `"<language>.<bundleVersion>.<overrideRevision>"` and `Cache-Control: private, no-cache`; `If-None-Match` → 304 |
| `PATCH /api/v1/admin/me/preferred-language` | body `preferredLanguage: TranslationLanguage \| null`, refused 422 when not enabled |
| `GET /api/v1/admin/i18n/coverage` | unchanged route and code (`settings:read`); `languageCodes` accepts translation languages |

New, session only (any admin): `GET /api/v1/admin/i18n/languages` →
`{ code, nativeLabel, shipped: boolean, completeness: number }[]` — the admin language picker's list.

## Admin — the editor (WP-3), `translations:read` / `translations:write`

| Method, path | Code | Notes |
| --- | --- | --- |
| `GET /api/v1/admin/i18n/translations` | read | query: `surface`, `namespace[]`, `q`, `languages[]` (shown), `scope` (`instance` \| channel id), `filter` (`overridden`, `missingIn:<lang>`, `status:<status>`, `source:module\|overlay`), `page`, `pageSize` (≤ 100). Row: `surface, namespace, key, shape, source, placeholders[], tags[], perLanguage{ effective, inheritedFrom, override?: { forms, status, revision } }`. Inactive modules' keys are absent |
| `GET /api/v1/admin/i18n/translations/entry` | read | query `surface, namespace, key, scope`; adds `requiredCategories` per language, the reference (defaults per shipped language), the inheritance chain per language, and for `base_changed` the old base text (from the save's audit entry) |
| `PUT /api/v1/admin/i18n/translations/override` | write | body `{ surface, namespace, key, language, salesChannelId: uuid \| null, forms, revision?: int }` → Command `i18n.translation_override.set`. 422 `TRANSLATION_OVERRIDE_INVALID` (`details.findings`), 409 `VERSION_CONFLICT`, 404 `NOT_FOUND` for an unknown or inactive-module key, 422 `TRANSLATION_LANGUAGE_DISABLED`, 404 for an unknown or inactive channel. 200 returns the row and `warnings[]` |
| `DELETE /api/v1/admin/i18n/translations/override` | write | same identity + `revision` → `.reverted` (instance) or `.reset` (channel) |
| `POST /api/v1/admin/i18n/translations/override/review` | write | identity + `revision` → `.reviewed` (status `base_changed` → `current`, base hash re-recorded) |
| `DELETE /api/v1/admin/i18n/translations/orphan` | write | identity → `.deleted`; only for `orphaned` |
| `GET /api/v1/admin/i18n/translations/summary` | read | per translation language: completeness overall / per surface / per module; counts per status |

Error codes are declared in `_i18n`'s manifest `errorCodes` with sentences in both bundles
(`check:error-translations`).

## Admin — storefront surface (WP-7), same codes

| Method, path | Notes |
| --- | --- |
| `POST /api/v1/admin/i18n/translations/storefront-catalogue/refresh` | write; pulls the storefront catalogue now; answers the snapshot's hash and `fetchedAt`, or 502 `STOREFRONT_CATALOGUE_UNAVAILABLE` (the old snapshot stays) |
| the editor routes above | accept `surface=storefront` (namespace `storefront`); the list's reply adds `storefrontCatalogue: { fetchedAt, reachable }` for that surface (US7 scenario 3's notice); the summary counts both surfaces |

The refresh is not a Command (owner ruling on WP-7): it refreshes cached data, so it is logged, not
audited.

## Public — storefront delivery (WP-7)

`GET /api/v1/i18n/storefront-overrides?language=<lang>[&salesChannel=<code>]` — no session; the
channel is the one the sales-channel middleware resolves (the storefront's `X-Sales-Channel`, or the
`salesChannel` query the middleware already honours on non-admin paths — which also makes the URL,
and so Next's cache key, differ per channel). Answers `{ language, channel, revision, entries:
Record<key, string> }` — layers 3–5, plural groups expanded, only keys with an effective override.
`Cache-Control: public, max-age=60`, `ETag` over the answer with `If-None-Match` compared weakly.
The route is `salesChannelAccess: 'open'` (ruling on #2449), which skips feature 154's channel access
check entirely: any caller can name any active channel (`salesChannel` or `X-Sales-Channel`) and read
that channel's override wording. Accepted because interface wording is not protected content — a
sign-in-only channel needs its texts on its sign-in page; operators must not put confidential
information into storefront translation overrides. A bound API key's answer is `Cache-Control:
private` and varies on `Authorization`. A language that is not enabled
answers 200 with no entries (owner ruling on WP-7). The resolved channel is used whoever the caller
is: R16's administrator rule is about API replies, not this storefront surface (owner ruling on WP-7).

## Storefront app (WP-8)

`GET /api/i18n/catalogue` (Next Route Handler) — `{ hash, locales: { [localeTag]: Record<key,
string> } }`, `ETag: "<hash>"`, honours `If-None-Match`. Public: the same data already ships in the
client bundle.

## CSV (WP-9)

`GET /api/v1/admin/i18n/translations/export.csv` (read; the list query) and
`POST /api/v1/admin/i18n/translations/import?dryRun=true|false` (write; `text/csv`, ≤ 5 MB). Columns:
`surface, namespace, key, form, language, channel, reference, current, override`. One Command per
changed row, `i18n.translation_override.imported`, inside one batch; the dry run returns every
finding per row and writes nothing; a real run refuses the whole file if any row has an error.
