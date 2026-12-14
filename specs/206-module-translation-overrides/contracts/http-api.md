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
| `GET /api/v1/admin/i18n/translations` | read | query: `surface`, `namespace[]`, `q`, `languages[]` (shown), `scope` (`instance` \| channel id), `filter` (`overridden`, `missingIn:<lang>`, `status:<status>`, `source:module\|overlay`), `page`, `pageSize` (≤ 100). Row: `surface, namespace, key, shape, source, placeholders[], tags[], perLanguage{ effective, inheritedFrom, override?: { forms, status, revision, salesChannelId? } }`. Inactive modules' keys are absent; an installed module that is off keeps its overrides hidden. Orphaned overrides (removed key, uninstalled module, deleted channel) are listed with their stored text only (`effective: null`); at `scope=instance`, `filter=status:orphaned` lists every channel's, each naming its channel in `override.salesChannelId`. A language in `languages[]` or `missingIn:<lang>` that is not enabled → 422 `TRANSLATION_LANGUAGE_DISABLED`. `surface=storefront` answers 200 with an empty list until WP-7 |
| `GET /api/v1/admin/i18n/translations/entry` | read | query `surface, namespace, key, scope`; adds `requiredCategories` per language, the reference (defaults per shipped language), the inheritance chain per language, and for `base_changed` the old base text (`previousBase`, from the row's `base_forms_at_save` column). Serves orphaned overrides too (empty reference and chain); a deleted channel's scope stays readable while it holds orphans |
| `PUT /api/v1/admin/i18n/translations/override` | write | body `{ surface, namespace, key, language, salesChannelId: uuid \| null, forms, revision?: int }` → Command `i18n.translation_override.set`. 422 `TRANSLATION_OVERRIDE_INVALID` (`details.findings`), 409 `VERSION_CONFLICT`, 404 `NOT_FOUND` for an unknown or inactive-module key, 422 `TRANSLATION_LANGUAGE_DISABLED`, 404 for an unknown or inactive channel. 200 returns the row and `warnings[]` |
| `DELETE /api/v1/admin/i18n/translations/override` | write | same identity + `revision` → `.reverted` (instance) or `.reset` (channel). 409 `VERSION_CONFLICT` for a stale revision or a row that is gone |
| `POST /api/v1/admin/i18n/translations/override/review` | write | identity + `revision` → `.reviewed` (status `base_changed` → `current`, base hash re-recorded). 409 `VERSION_CONFLICT` for a stale revision or a row that is gone |
| `DELETE /api/v1/admin/i18n/translations/orphan` | write | identity → `.deleted`; only for `orphaned`; 409 `VERSION_CONFLICT` when the row is gone |
| `GET /api/v1/admin/i18n/translations/summary` | read | per translation language: completeness overall / per surface / per module; counts per status |
| `GET /api/v1/admin/i18n/translations/channels` | read | every sales channel, active and inactive, as `{ id, code, name, active }` (`ListTranslationScopeChannelsResponseSchema`), read through the kernel's `salesChannelResolutionPort`; the Scope picker's list (FR-022) and the channel names of the editor's title and of orphaned overrides. Added after WP-4: the picker read `GET /api/v1/admin/sales-channels`, which a role holding only the translation codes is refused |
| `GET /api/v1/admin/i18n/translations/modules` | read | every present module that ships a translation bundle, as `{ id, name }` in the reader's language (`ListTranslationScopeModulesResponseSchema`); the module filter's labels. Added for issue #2480: the filter previously read `GET /api/v1/admin/modules`, which needs `platform.modules.read` and left a translation-only role seeing raw ids |

The permission gate runs as a pre-handler, after Fastify parses the body: a write with malformed JSON
answers 400 before the permission check, so a caller without `translations:write` sees 400 rather than
403 for it. A well-formed body without the permission answers 403.

A status re-derivation writes each row only at the revision it read, so a save made meanwhile keeps
the status its own Command gave it. If the work after a write's commit (the announcement or the
re-derivation) fails, it is logged and the write still answers success.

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

**As built (#2425).** The shapes are `packages/contracts/src/translation-overrides.ts` § CSV.

- **Export** — query `ExportTranslationsQuerySchema` (the list's, without `page`/`pageSize`; the
  admin sends the edited language only). Columns, in order (`TRANSLATION_CSV_COLUMNS`):
  `surface, namespace, key, form, language, channel, placeholders, reference, current, override,
  status, revision` — `placeholders`, `status` and `revision` added to the planned set so a
  translator sees what a text may use and the import can check concurrency. One row per key, form
  the language requires (`other` for a message), language and scope; orphaned overrides are not
  exported. UTF-8 with a BOM; `Content-Disposition: attachment;
  filename="translations-<language|all>-<instance|channel-<id>>.csv"`; `Cache-Control: no-store`.
  Cells that a spreadsheet would read as a formula (leading `=`, `+`, `-`, `@`, tab, CR, after any
  run of apostrophes) get one leading apostrophe; the import drops exactly one, so every text
  round-trips byte for byte.
- **Import** — body `text/csv` or a JSON string (the admin client sends JSON). Required header
  columns `TRANSLATION_CSV_IMPORT_COLUMNS` (`surface, namespace, key, form, language, channel,
  override, revision`); the others may be missing or edited. File refusals answer
  `VALIDATION_FAILED` with `details.code` ∈ `TRANSLATION_CSV_FILE_REFUSALS`: 413 `csv_too_large`,
  413 `csv_too_many_rows` (more than `TRANSLATION_CSV_MAX_ROWS` = 5,000 rows with an override,
  `details.maxRows`), 400 `csv_encoding` (the decoded body holds U+FFFD: the bytes were not
  UTF-8; the admin sends the file's text as read, so the server's check covers it), 400
  `csv_empty` / `csv_columns_missing` / `csv_columns_duplicate` (+ `details.columns`). The
  separator is a comma, or a semicolon when the header row has semicolons and no comma. Rows
  whose `override` is empty or only spaces are skipped (an import never deletes). A channel id
  compares in lower case. Each finding names its `column` and its scope (`salesChannelId`,
  `null` for the instance). Rows are grouped per override
  and validated with `validateOverride` against the English source; row refusals are
  `TRANSLATION_IMPORT_ROW_CODES`. Row numbers are a spreadsheet's (header = 1).
- **Surfaces** — both, since WP-7: the export writes the list of the surface it is asked for, and
  an import row's `surface` picks the catalogue its key, English source and stored override come
  from. A `surface` cell naming neither is `SURFACE_UNSUPPORTED`. A storefront write posts the
  storefront's cache tags after the commit, once per language and scope.
- **Concurrency** — `revision` must equal the stored override's revision, or be empty when none is
  stored; otherwise `VERSION_CONFLICT` on that row. An override whose stored forms equal the file's
  counts as unchanged and is never refused for its revision.
- **Reply** — `ImportTranslationsResponseSchema`: `{ dryRun, applied, rowsRead, overridesChanged,
  overridesUnchanged, rowsWithErrors, findings }`. A real run with any error answers 422
  `TRANSLATION_OVERRIDE_INVALID`, `details.findings` = the error findings
  (`ImportTranslationsRefusedDetailsSchema`); no new error code.
- **Write** — a parent `i18n.translation_import.batch` Command (not audited itself) runs one
  `i18n.translation_override.imported` child per changed override in one transaction; each child's
  after-state carries the shared `importId`. Snapshot publishes and status derivation run once per
  namespace/language/scope after the commit.
- **Write, set-based (review of #2456)** — the parent reads and locks every named override in one
  statement per 1,000 rows, checks the revisions, and inserts and updates the rows set-based. The
  `.imported` children then record the state the parent wrote: each is still one Command with its
  own audit entry, hooks and outbox rows, but writes nothing itself. The global
  `translation_override_revision` is bumped **once, last**, so the import's overrides share one
  revision and the counter row is locked only until the commit. Measured on a 5,000-row file
  (4,973 overrides): 18.2 s before and 1.2–1.6 s after, and an editor save issued during the
  import waited 16.6 s before and 0.6 s after. A channel row inherits the instance text the same
  file writes, wherever the two rows stand in the file.
