# Research: Bulk import and export of SEO metadata

Measured against `origin/master` `f3825832ea`; revised after review of PR #2685 against `fab0206ecc`; amended 2026-12-23 (R-14 – R-17, requirements from spec 220) against `c3a2e4081c` and `origin/integration/220-page-robots-canonical` `18558baceb`. Sibling specs read from `origin/feat/213-url-redirects`,
`origin/feat/214-category-url-keys` (PR #2679) and `origin/feat/215-product-reviews` (PR #2677).
Each decision is stated as decision → rationale → alternatives rejected.

## R-1 — What `seo` stores, and how it is scoped

**Finding** (`packages/modules/seo/src/backend/entities/seo-meta-override.entity.ts`,
`packages/contracts/src/seo.ts`): one table, `seo_meta_overrides`, `@GlobalEntity()`, with five
nullable value columns — `title` (160), `description` (400), `og_title` (160), `og_description`
(400), `og_image_url` (2 048) — addressed by (`entity_type` ∈ `product` | `category` | `cms_page`,
`entity_id`, `sales_channel_id?`, `locale?`).

- A **product** row sits at Global (no channel, no locale), Channel, or Channel × language; there is
  no language-only product row (feature 174, FR-010). On a product row `NULL` inherits and `''` is a
  deliberately empty override. Product rows are written **only** inside `catalog`'s save Command
  through `seoProductMetaWritePort` (`services/product-meta-write.ts`); the generic `PUT`/`DELETE`
  refuse a product (`refuseProductWrite` in `routes.ts`).
- A **category** or **CMS page** row sits at a language only; naming none is `en-US`; a channel is
  refused. Written by `seo_meta_override.upsert` / `.delete` Commands
  (`commands/seo-meta-override.commands.ts`, not reversible), `catalog:write`.
- Nothing per page stores robots or canonical: robots is the setting `seo.default_robots` per
  channel; canonical addresses come from URL keys (storefront `localizedAlternates`).

**Decision**: "SEO metadata" in this feature is the five columns. Robots and canonical are out of
scope (ruling OQ-3).

*(2026-12-23, requirements from spec 220)* — the finding is true of `c3a2e4081c`, 216's base, and
stops being true when spec 220's PR-1 reaches `master`: its migration `seo_page_directives`
(`packages/modules/seo/src/migrations/20261222T185627_seo_page_directives.ts` on
`integration/220-page-robots-canonical`) adds `robots`, `canonical_kind`, `canonical_entity_type`,
`canonical_entity_id` and `canonical_path` to **the same** `seo_meta_overrides` row, and widens
`seoMetaOverrideAuditState` with `robots` and `canonical` (the canonical as its one-string cell). So
the premise of the nine requirements holds — the directives are on the row 216 imports — but only
once 220's PR-1 is merged, which may come before or after 216's PRs. 216 is therefore designed
against seo's **own** whole-row functions rather than against a list of columns (R-16), and its
tests prove the whole-row rules on 216's base with a reduced column table (R-14).

## R-2 — Two latent gaps found while reading (ruling OQ-1)

1. `walkSeoScopes(rows, address.channelId, walkLanguage, …)` is called with `channelId = null` and
   the language for a category or CMS page, and `scopeChain` then only looks for a row with neither
   channel nor locale (`meta-tag-resolver.service.ts`, `scopeChain`). Category and CMS rows always
   carry a locale, so the resolver returns the derived rule and `sources` say `derived` even when an
   override exists. The admin `GET /api/v1/admin/seo/meta/:entityType/:entityId` shows the override
   (`override`) beside a wrong `resolved`.
2. The storefront never asks `seo` about a category or CMS page:
   `storefront/app/(catalog)/c/[slug]/page.tsx` titles a category with its name;
   `storefront/app/(content)/[...slug]/page.tsx` uses `cms`'s own `meta` fields.

Both gaps affect **admin-entered overrides today**, not only imported ones: an operator's override
is saved, audited and silently ignored.

**Decision (ruling OQ-1, 2026-12-17)**: two bugs, filed as **#2687** (resolver) and **#2688**
(storefront rendering), each fixed in a small standalone PR **before** 216's implementation ships —
bugs come before features. 216 does not fix them. Releases are lockstep, so the gate is a merge
gate. As amended on 2026-12-17 (on the owner's behalf), it holds the category/CMS sheet only:
PR-3 opens with the full gate check as its first task and PR-4b (the sheet's admin UI) follows it,
while PR-1, PR-2 and PR-4a (products and their admin UI, which render today) ship on their own, worded products-only (plan.md § *Release gate*). The documentation limitation (spec FR-053) is written only if the gate
is waived for a slip.
**Alternatives rejected**: *fix both inside 216* — they are defects of shipped behaviour that hit
admin-entered overrides now and should not wait for a feature; *ship 216 first and document the
limitation* — it would invite operators to import thousands of texts that have no effect;
*drop categories and CMS from 216* — the export half (portability) is wanted regardless.

## R-3 — Where the adapters live

**Decision**:
- **Products file SEO columns**: no new adapter. The products adapter in `import_export`
  (`services/adapters/products.adapter.ts`, grammar in `products-csv-grammar.ts`) parses them and
  hands them to `catalog` as ordinary scoped cells (`ProductImportRow.cells`, field
  `seo:<field>`, already a `FieldPath` member in `packages/contracts/src/product-scope-model.ts`).
  `catalog`'s per-product Command `product.scoped_values.import`
  (`packages/modules/catalog/src/backend/services/scoped-values-import.ts`) writes them through
  `seoProductMetaWritePort` on its own `em`, exactly as its save Command does
  (`commands/scoped-values.commands.ts`, steps 4 and 8).
- **SEO sheet**: a new adapter `seo-meta.adapter.ts` in `import_export`, `owners: ['seo']`, which
  maps columns and calls two `seo` ports — `seoMetaOverrideReadPort` (export rows) and
  `seoMetaOverrideCommandPort` (validate, dry run, write) — declared `degrades-without` in
  `import_export`'s manifest.

**Rationale**: it is the shape D-74 gave the centre and the shape 213 (`url-redirects.adapter.ts`
over `urlRedirectRuleReadPort` / `urlRedirectRuleCommandPort`, research R-16) and 215
(`product-reviews.adapter.ts` over `productReviewImportPort`) chose: `import_export` owns the CSV
codec, header validation, row numbering and the entity registry; the owner validates against stored
data and writes in its own Command. For products, one product's change stays one Command and one
audit entry whatever families it touches — the property feature 174 built the save around.
**Alternatives rejected**:
- *A `seo`-owned products adapter or a column-contributor registry* (`seo` contributing
  `seo:*` columns to the products file): a second writer of a product in the same file, two audit
  entries per product row, two transactions that can half-apply, and a registry with one
  contributor (YAGNI). `catalog` already holds the `refuses-without` edge to
  `seoProductMetaWritePort`, so no coupling is added.
- *Category SEO in the categories file* (`seo:title[<locale>]` columns beside 214's `urlKey@…`):
  the categories file is `catalog`'s Command (`catalog.categories.import`, all-or-nothing); SEO rows
  are `seo`'s. Two owners in one file means one transaction across them or none. CMS pages have no
  file at all, and filter landing pages (#2668) would need a third.
- *Per-owner adapters in `seo`*: modules do not register adapters today — the list is a literal in
  `import-export-service.ts`; a registry is a change of the centre for one adapter (YAGNI; 213 and
  215 add theirs to the literal).

## R-4 — Products file: grammar, encoding and the profile opt-in

**Decision**:
- Grammar: `FIELD` in `products-csv-grammar.ts` gains
  `seo:(title|description|ogTitle|ogDescription|ogImageUrl)`; Global, Channel, Channel × language
  and source-locale forms all follow (scope sets are `ALL` in `PRODUCT_FIELD_SCOPE_SETS`). All five
  are text columns: read verbatim, formula guard both ways.
- The profile carries `allowSeoColumns: boolean` (default `false`). Without it, the adapter drops
  the SEO columns before planning and adds one warning `seo_columns_ignored` naming the profile setting, with the column names
  and the count of non-empty cells. With it, the cells go to `catalog` and the adapter passes
  `writeSeo: true` in `importProducts`' options; the warning travels on `import_export`'s own report
  (`importExportImportReportSchema`), not on `catalog`'s `BulkImportReport`, whose widening the
  call direction of `contract-surface.md` forbids; `catalog` refuses SEO cells (`not_supported`)
  unless that option is set, so the opt-in is enforced at the writer too (defence in depth).
- `integrationWritableField` is unchanged: the PIM connector path (`path: 'connector'`) keeps
  refusing `seo:*`.

**Rationale**: every products CSV upload already runs under an operator-created profile
(`requiresProfile`, `422 IMPORT_PROFILE_REQUIRED`); the profile is what tells a one-off migration
from a recurring file, so it is the natural home of the opt-in, and it is audited by the existing
`import_profile.update` Command. The question the issue left open — does an operator's upload need
the flag at all? — answers itself: there is no products CSV upload without a profile, and the same
operator uploads both kinds of file.
**Alternatives rejected**: *a permission code instead of a flag* — the same person runs both files;
*refuse the file without the flag* — breaks re-importing every export through existing profiles
(ruling OQ-2); *refuse changed cells* — a second compare path for one family; *no defence in the writer* —
a future caller of `catalogBulkImportPort` would bypass the opt-in silently.

## R-5 — Products file: export

**Decision**: `catalog`'s `exportScopedValues()` (`catalog-bulk-import.service.ts`) adds the SEO
cells while `seo` is present: it reads every product override through a new paged method on
`seo`'s read port and applies the same orphan rule it applies to its own cells (a channel the
product left, a language the channel dropped ⇒ not exported). Global SEO values, which have no fixed
column, travel in a new optional `globalColumns` member of `ScopedValuesExport`; the products adapter
writes them after the fixed header, then the scoped columns. Column order: `seo:title`,
`seo:description`, `seo:ogTitle`, `seo:ogDescription`, `seo:ogImageUrl`, after `catalog`'s own
ranked fields and attributes.

- **Cell for "no own value"**: `INHERIT` in a Channel or Channel × language column (master's rule,
  `products.adapter.ts`), but an **empty cell in a Global column** — Global has nothing to inherit
  from and the import refuses `INHERIT` there (`inherit_at_global`). 216 adds the first data-driven
  Global column, so without this every product lacking a Global SEO value would make its own export
  unimportable. `NULL` stays the spelling of a stored `''`.
- **Width**: SEO adds 5 × (1 + C + C × L) columns at C channels and L languages — 105 at 5 × 3.
  The products import refuses more than 500 columns. The export therefore takes
  `?columns=all|catalog|seo` (default `all`; `seo` = `sku` + SEO columns) and refuses with
  `422 IMPORT_EXPORT_TOO_MANY_COLUMNS { columns, limit }` and a sentence offering the partial
  exports **only where SEO columns take a file past 500** (and `seo` above 500). `catalog` — today's
  file — is never refused, and an instance already past 500 catalog columns keeps its exports as
  today: refusing it would be a breaking change 216 has no reason to make (review of PR #2685, N1).
  Other entities ignore `columns`, as the export route ignores every query parameter today.

**Rationale**: the products file's scoped columns have one producer, which owns the orphan rule
that keeps a re-import a no-op (FR-114 of 174). A new optional member and an optional argument keep
the port compatible (`contract-surface.md`).
**Alternatives rejected**: *the products adapter reads `seo` directly* — the orphan rule would be
written twice; *nullable `channelId` on existing columns* — widens a published return type;
*silently splitting one export into several files* — a zip or multi-file download the centre does
not have; *raising the 500-column cap* — a security bound of 174's (C2/C3), not 216's to move;
*`INHERIT` at Global, accepted on import as "no change"* — a token meaning two things.

## R-6 — Products file: writing, auditing, events

**Decision**: in `planIntegrationCells` (path `import`, `writeSeo`), an `seo:<field>` cell is
validated with the save's own schema (`scopedValueChangesSchema.seo`), its scope with
`resolveRequestScope` (membership, offered languages), and collected per scope into SEO changes. In
`runScopedImport`'s Command: probe `effectiveState.isPresent('seo')` (absent ⇒ the SEO cells are
refused `not_supported`, the rest applies); `readWithin` the named fields; drop cells equal to what
is stored (FR-006); `applyWithin` the rest on the Command's `em`; add `seo:<field>@<scope>` before
and after to the audit entry (the save's `addSeoAudit` shape); put `seo:<field>` into the hook data
(`importHookScopes`, as the save's hook data does in `scoped-values.commands.ts`) so field rules and
command hooks see the same cells from either door; add `seo` to `changedFields`, so
`product.updated.v1` and the outbox name it. The dry run (`planScopedImport`) runs the same
validation and the same unchanged check with `readWithin` on its read `em`.

`search` indexes no SEO field, yet its `product.updated.v1` subscriber
(`packages/modules/search/src/backend/services/search-event-subscriber.ts`) re-indexes on every
event: a 30 000-product SEO import would queue 30 000 useless re-indexes. Its subscriber skips an
event whose `changedFields` are exactly `['seo']`.

**Rationale**: the save already does each step; reusing them makes the import take exactly the
editor's refusals (the guarantee feature 174 gives every other family).
**Alternatives rejected**: *a separate SEO Command per row* — two audit entries per product, and an
SEO refusal could not roll back the row's catalog cells; *accept the re-index load* — it is pure
waste and the filter is one condition in the owner's subscriber; *drop `seo` from `changedFields`*
— hides a real change from every other subscriber.

## R-7 — The SEO sheet format

**Decision**: one row per (page, language) — `entity_type`, `id`, `key`, `language`, `title`,
`description`, `ogTitle`, `ogDescription`, `ogImageUrl`. `entity_type` ∈ `category` | `cms_page`.
Entity slug `seo-meta` (kebab-case, as `check:naming` asks of a route segment; was `seo_meta`; every
existing slug is snake_case).

- **Identity** per 214's ruling OQ-3: `id` wins when present, looked up **within the row's
  `entity_type`**; else (`entity_type`, `key`).
- **Category key**: the Global URL key, compared after spec 214's normalisation (NFC, lower case),
  so a key re-typed in a spreadsheet or exported from a system that writes decomposed characters
  still matches. Categories come from one `catalogCategoryReadPort.listAll({ liveOnly: true })` *(2026-12-23, PR-3;
  was `false`)*: `liveOnly` means "not deleted", so inactive categories are included and deleted ones
  are not.
- **CMS key**: the page's **slug** — `CmsPageRecord.path` is `@deprecated Use slug`, and spec 213
  keys a CMS page by slug (`specs/213-url-redirects/contracts/csv-format.md`, column `target`). A
  slug is not unique across parents, and `findByPath` is a `findOne` that could never report an
  ambiguity, so `cms` gains `CmsPageReadPort.listBySlugs(slugs)` returning every page per own slug
  (additive method, `mod-cms` changeset); two ⇒ `ambiguous_key`, and the operator uses `id`.
  Per-language slug translations are not matched: the export writes the own slug, and a key that
  could name a page through any language's slug would multiply ambiguities for no gain.
- **Pages covered**: every non-deleted category, active or not, and every existing CMS page. A
  migration sets SEO before a category goes live. This is wider than the SEO editor's `PUT`, which
  refuses an inactive category (`MetaTagResolverService.loadRuleSource` answers 404 — feature 068);
  an inactive category's override simply has no effect until the category is active.
  **Decision and consequence** (review of PR #2685, N4): the editor's `GET` goes through the same
  `loadRuleSource`, so an override imported for an inactive category cannot be seen or edited in
  the admin's SEO editor until the category is activated. Accepted: the sheet's export shows it, the
  sheet changes or removes it, undo reverts it, and the documentation says so. *Rejected*: refusing
  inactive categories (blocks pre-launch migration); widening the editor's `GET`/`PUT` to inactive
  categories here (a change of feature 068's behaviour, out of scope — it can follow as its own
  issue).
- **Cells**: the products file's cell encoding (`decodeCsvScopedCell` / `encodeCsvScopedCell`):
  empty = no change, `INHERIT` = clear, `NULL` refused (`not_emptyable` — the editor's `PUT`
  requires `min(1)` or `null`), formula guard both ways. Unknown header ⇒ whole file refused.

**Rationale**: a long format maps one row to one stored override, so the sheet needs no grammar per
entity type and #2668's landing pages can join by adding an `entity_type` value (and, if they are
channel-scoped, an additive `channel` column, spelt as in 213's file). Reusing the products file's
cell tokens keeps one vocabulary across the centre.
**Alternatives rejected**: *wide format* (`title[pl-PL]`, `title@*/pl-PL`) — `<field>[<locale>]`
already means "a source locale mapped by the profile" in the products file, and `@<channel>` has no
meaning for a language-only row; *a `channel` column now* — always empty (YAGNI); *an `action`
column* (213 has one) — "all fields `INHERIT`" already removes an override; *CMS by path* —
deprecated, and diverges from 213; *active categories only* — blocks the migration case for no
safety gain (the override is inert until activation).

## R-8 — Validation

**Decision**:
- Lengths: the stored limits (R-1). Image URL: `ogImageUrlSchema` (http(s) without credentials, or
  a single-`/` path). Category/CMS rows: what `upsertSeoMetaOverrideRequestSchema` accepts. Product
  cells: the save's schema, widened for the image URL per ruling OQ-4.
- Display-length warnings: title > 60, description > 160 — the resolver's own `TITLE_MAX` /
  `DESCRIPTION_MAX`, moved to contracts as `SEO_TITLE_DISPLAY_LENGTH` and
  `SEO_DESCRIPTION_DISPLAY_LENGTH`. One warning per column `{ kind: 'seo_display_length', column,
  limit, rows, firstRows }` (≤ 20 row numbers), so 50 000 long titles cost one entry.
- Language (sheet): exactly what the editor accepts — 2 to 10 characters
  (`seoMetaScopeQuerySchema.locale`), so `es-419` and `zh-Hant` round-trip. A language no sales
  channel offers is written and warned (`language_not_offered`), because the editor's `PUT` accepts
  it too. The unique index on overrides is case-sensitive, so a page may hold `pl-PL` and `pl-pl`;
  a row addresses the override with exactly its spelling, else the one override that matches
  case-insensitively (several ⇒ `ambiguous_language`), else a new override spelt as the first
  channel offering the language spells it. Duplicates are detected on the resolved override.
- No robots values and no canonical guard: neither is stored (R-1, ruling OQ-3; feature issue #2689).
  *(2026-12-23, requirements from spec 220)*: 216 defines none; spec 220's PR-6 supplies both as
  checks of its two columns through the seam of R-15.
- *(2026-12-23, requirements from spec 220)* Refusal codes name the reason in both files: the
  products file reports `too_long` / `unsafe_url` / `inherit_at_global` as `seo`'s write port already
  calls them (`validateMeta` in `packages/modules/seo/src/backend/services/product-meta-write.ts`),
  instead of the generic `invalid` the first draft took from the save's schema (R-15).

**Alternatives rejected**: *refuse > 60 / > 160* — the issue says warn, and the editor stores up to
160 / 400; *refuse control characters* — the editor accepts them; the two doors must agree; *the
products grammar's `[A-Za-z]{2,3}(-[A-Za-z]{2})?`* — stricter than the editor, so rows the editor
wrote could not be re-imported; *case-insensitive matching always* — two stored spellings would
collide as duplicates on a round trip.

## R-9 — The SEO sheet's write, audit and undo

**Decision**: `seoMetaOverrideCommandPort.importOverrides(rows, { dryRun, fileName, source })`.
Dry run: a read, no Command. Apply: one Command `seo_meta_override.import` (objectType
`seo_meta_import`, objectId = the import id): bulk upsert/delete of the accepted rows in one
transaction; a `seo_meta_imports` row holding counts, and one `seo_meta_import_items` row per changed
override (`before` / `after`, address, ordinal) written in the same transaction in batches of 1 000;
audit `before: null`, `after: { importId, created, updated, removed, unchanged, refused }`. Nothing
changed ⇒ no row, `skipAudit`, `importId: null`.

Undo: Command `seo_meta_override.import.revert` through the platform's `applyUndo`
(`@endora-commerce/platform/commands`, `reversible.ts`), reading items in pages of 1 000:
- `readCurrent` reads **by address** (`entity_type`, `entity_id`, `locale`), not by the old id, so a
  row re-created at the address of an override the import removed is seen and is a conflict — the
  undo never collides with the unique index.
- `applyUndo` checks `matchesBefore` before conflicts: an override the import created and somebody
  deleted since is already in its prior state and counts as reverted, not as a conflict.
- Everything restored, or already in prior state ⇒ `reverted`; some conflicts ⇒
  `partially_reverted`; nothing restored ⇒ `undoStatus` stays `none` and the import stays revertible
  (nothing changed; the operator may resolve and retry). `reverted` and `partially_reverted` are
  final (`409 SEO_META_IMPORT_NOT_REVERTIBLE`), as in 213.

Retention: the import Command deletes the items of every import beyond the 20 most recent and sets
`revertible = false` on it; no worker.

**Rationale**: 213's model (R-15, R-16) in the platform's existing reversible-operation contract;
`audit-state.md` §4 keeps pre-state out of the audit entry. A single jsonb column would hold up to
50 000 before/after records — tens of MB read and written whole; a child table is paged and indexed.
**Alternatives rejected**: *one Command per row* (50 000 audit entries, no whole undo); *undo from
the audit log* (refused by `audit-state.md` §4); *`revert_state` jsonb on the import row* — size;
*time-based retention with a purge worker* — a count bound needs no queue; *conflict for
created-then-deleted* — it would need a custom `matchesBefore` to report a state that is in fact
the goal state.

## R-10 — Size, encoding and performance

**Decision**:
- **Limits per file**, the products file's: ≤ 10 MiB body (`413`), ≤ 50 000 rows, ≤ 500 columns.
  The sheet's row cap is checked by the adapter before the port, `400 VALIDATION_FAILED` — the same
  status the products file uses; the port repeats it as a defence. The SCs are stated per file: a
  30 000-product migration in two languages is ≈ 13–15 MB and is imported as three files.
  Sheet on a static route `POST /api/v1/admin/import/seo-meta` (10 MiB; the parametric route keeps
  the server default).
- **Encoding**: the centre decodes every import body with a fatal UTF-8 decoder and refuses a body
  containing U+FFFD (what a lossy re-encoding leaves), `400` naming the first row. Today the bytes
  never reach the route: `import_export` registers its `text/csv` parser with `parseAs: 'string'`
  (`src/backend/index.ts`), so Fastify has already decoded them lossily. The parser moves to
  `parseAs: 'buffer'` (it is registered in the module's encapsulated `ctx.routes` context, so no
  other module's CSV route is affected; `hasContentTypeParser` also sees an inherited parser, so the
  registration removes an inherited `text/csv` parser in this context before adding its own rather
  than silently keeping a string one). `importCsv` already accepts a `Buffer`. Without the switch a
  cp1250 re-save of Polish text imports as mojibake, and only the U+FFFD scan would catch it. The products and `seo-meta` exports start with a UTF-8 BOM (`parseCsv` strips it), so
  Excel opens and re-saves them as UTF-8.
- **Performance**: keys resolve in bulk (one category list, one `listBySlugs` per batch, `findByIds`
  for ids). Writes are batched inside the one Command. Targets: sheet dry run and apply of 50 000
  rows ≤ 60 s each (SC-003); a 10 000-product products file no slower than without SEO columns on `master` before (SC-001). If apply exceeds the
  bound, the fallback is a BullMQ job behind the same port (Principle X), decided on the
  measurement — 213's rule.

**Alternatives rejected**: *raise the body limit* — a security bound of 174's; *detect and convert
cp1250* — a guess on Polish/Czech/German bytes that fails silently on the rest; *no BOM* — Excel's
default reading is the cause of the problem.

## R-11 — Off-state (Principle XVII)

**Decision**:
- `seo` off ⇒ `catalog`'s export omits SEO (presence probe, D-44 shape).
- Products import with `seo:*` columns: the profile decides, as it does while `seo` is on. A
  profile **without** `allowSeoColumns` ignores them with the `seo_columns_ignored` warning — a
  nightly PIM sync whose file carries SEO columns keeps working while `seo` is off. A profile
  **with** it refuses the file (*"SEO is switched off: remove the column or use a profile that does
  not allow SEO columns"*) — its operator asked for SEO writes that cannot happen. Ignored headers
  are still validated by the grammar (channel, language, duplicates), so whether a file is valid
  never depends on the opt-in or the module's state.
- The SEO sheet: `owners: ['seo']` ⇒ withdrawn from `GET /import-export/entities`, `404` on its
  routes (the centre's existing rule). `seo`'s import list and undo routes answer `503
  MODULE_DISABLED` through the registration seam. Rows, import records and items are kept.
- The profile flag is kept; the admin dialog hides it while `seo` is not present.
- `catalog` or `cms` off ⇒ `seo` cannot be on (binding dependencies), so no further case.
- `import_export` off ⇒ `seo`'s import list and undo keep working (they are `seo`'s).

**Alternatives rejected**: *refuse every file with SEO headers while off* — breaks the recurring
sync the opt-in exists to protect; *ignore even through an opted-in profile* — silently drops data
an operator deliberately asked to write.

## R-12 — Announcement, settings, permissions, palette

- **Storefront announcement**: product SEO changes reach the storefront exactly as an editor save
  does — `product.updated.v1` with `seo` in `changedFields` and `catalog`'s outbox. For category and
  CMS overrides, #2688 introduces whatever signal the editor's `seo_meta_override.upsert` /
  `.delete` give the storefront (a domain event or a cache-tag invalidation through the Redis
  lifecycle pub/sub pattern). The sheet's import and revert Commands use the **same** signal for
  every changed (`entityType`, `entityId`) pair, once per Command, in batches of ≤ 1 000 — designed
  and tested in PR-3, after the gate has made #2688's mechanism known. No new mechanism.
- **Search**: the sheet has no effect on search (search indexes no SEO field). Product SEO events are
  skipped by search (R-6).
- **Sitemap** *(2026-12-23, requirements from spec 220; the first draft's "no sitemap effect" is
  withdrawn)*: a sheet row that changes a robots directive or canonical override changes what the
  sitemap lists, so it is announced with `SEO_PAGE_DIRECTIVES_CHANGED_EVENT`, whose subscriber marks
  the parts (R-17). Rows that change only the five values have no sitemap effect. Products: OQ-7
  (spec.md § *Rulings*) is ruled B (2026-12-23) — product events name `seo:<field>` beside `seo`, so
  spec 220's directive handler can narrow to `seo:robots` / `seo:canonical`; `seo`'s
  `marksSitemapStale` ignores both.
- **Settings**: none. Limits and the undo depth are constants in contracts; no secret.
- **Permissions**: none new. Products file: `catalog:read` / `catalog:write` as today; a narrowed
  administrator (spec 202, `refusedToNarrowedProductScopes`) keeps getting `403` on it. SEO sheet:
  `catalog:write` both ways (ruling OQ-6), `refusedToNarrowedProductScopes: false` (no product in
  it); the any-of gate in `import_export/src/backend/routes.ts` already contains the code. Undo:
  `catalog:write`.
- **Palette**: no new screen, so no new action (Principle XVI is met by the existing `open-seo` and
  `open-import-export-center`). English words go in their manifest `keywords`; Polish words in the
  bundles under `keywordsKey` (`module-admin-surfaces.md`, palette item 3).
- **Tenancy**: `seo_meta_imports` and `seo_meta_import_items` are `@GlobalEntity()` (operator
  configuration of platform-global rows), classified for `check-entity-tenant-classification`; no
  tenant-scoped data is touched.

## R-13 — Consistency with 213, 214, 215

| Point | 213 | 214 | 215 | 216 |
| --- | --- | --- | --- | --- |
| Adapter home | `import_export`, owner ports | `import_export` (categories adapter) | `import_export`, owner port | `import_export`; owner ports for the sheet, `catalog` for products |
| Scope grammar | `channel` + `language` columns | `urlKey@<channel>[/<lang>]` | `channel` + `language` columns | products: `seo:<field>@<channel>[/<lang>]` (214's grammar); sheet: `language` column (213/215 style, no channel scope exists) |
| Identity | natural key; CMS page by slug; `id` export-only | `id` wins, export writes `id` (ruling OQ-3); keys NFC + lower case | `source` + `external_id` | `id` within type wins, export writes `id` (214 OQ-3); category Global key NFC + lower case (214); CMS page by slug (213) |
| Cell tokens | — | `INHERIT`, `NULL` refused | — | `INHERIT`; `NULL` on products, refused on the sheet (as 214 refuses it for keys); Global SEO "no value" exported empty |
| Refusals | per row, rest applies; `DUPLICATE_IN_FILE` | per row / per cell | per row | per cell (products), per row / per cell (sheet); `DUPLICATE_IN_FILE` |
| Write | one `url_redirect.import` Command | one `catalog.categories.import` | Command per 500-row batch | one Command per product; one `seo_meta_override.import` |
| Undo | whole import, conflicts | — | none | sheet: whole import, conflicts, items table; products: none |
| Off | entity withdrawn | — | entity withdrawn | sheet withdrawn; SEO columns ignored without opt-in, refused with it, not exported |
| Docs | Magento-free | — | Magento 2 mapping | Magento 2 mapping (category by `id` or `store_id = 0` `url_key`) |

## R-14 — One column table per file; return types open to later columns *(2026-12-23, requirements from spec 220)*

**Decision**:
- Each file's SEO value columns are **data**, one table per file, published in
  `packages/contracts/src/seo.ts`: `SEO_PRODUCT_FILE_COLUMNS` (products file) and
  `SEO_META_SHEET_VALUE_COLUMNS` (the sheet), both typed `readonly SeoFileColumn[]` — never `as const`,
  so a row added later changes a value and no published type. A row holds the column's `field` (the
  key of the value in `seoMetaOverrideAuditState`), its spelling in the file, its position, its `NULL`
  rule and its display-length warning (`contracts/ports.md` §11). The functions of a column — its
  **reader** and its **check** — are `seo`'s, in a binding keyed by the same `field`
  (`packages/modules/seo/src/backend/services/seo-file-columns.ts`, new). The full tables, with 216's
  rows filled in and spec 220's rows marked as PR-6's, are in `contracts/products-csv-seo.md` §1a and
  `contracts/seo-meta-sheet.md` §2a.
- Every consumer derives from the table instead of naming the five fields: the products grammar's
  `seo:` families, the cell counts, the warnings, the opt-in drop and the off-state refusal
  (`import_export`); the SEO branch of `catalog`'s import planner and the export's SEO columns
  (`catalog`); the sheet's header, adapter and import service (`import_export`, `seo`). Spec 220's
  PR-6 therefore adds two rows to each table and two bindings to `seo`, and touches no consumer —
  but it **must** widen `seo`'s own product write port (`readWithin` / `applyWithin` in
  `product-meta-write.ts`, and `SEO_PRODUCT_ROW_VALUE_PROPERTIES`) to store the two values: since the
  review of #2959 both throw on a field outside the five, so a binding added without that fails the
  import call loudly rather than being reported and audited as written with nothing stored.
- The new published types are open to later columns:
  - `SeoProductOverrideRow.values: Readonly<Record<string, SeoProductMetaOwnValue>>` (was
    `Partial<Record<SeoProductMetaField, …>>`), keyed by `field`;
  - `SeoMetaExportRow.values: Readonly<Record<string, string | null>>` (was five named members);
  - `SeoMetaSheetRow.cells: Readonly<Record<string, SeoSheetCellOp>>` (was five optional members);
  - `ScopedValuesExport.globalColumns?: Array<{ field: SeoColumnFamily }>` (was `FieldPath`), with
    `SeoColumnFamily` = `` `seo:${string}` ``;
  - **`ScopedValuesExport.seoScopedColumns?`** — new optional member holding **every** Channel and
    Channel × language SEO column (216's five and 220's two), same element shape as `columns` but with
    `field: SeoColumnFamily`. SEO columns never enter `columns`, whose `field: FieldPath` stays as it is;
  - `ProductImportCell.field: FieldPath | SeoColumnFamily` — a parameter type (write direction), so
    widening it is compatible; without it PR-6's `seo:robots` cells could not reach `importProducts`.

**Rationale**: `FieldPath` is read in the answers of `catalogBulkImportPort.exportScopedValues` and
`catalogProductCommandPort.applyScopedValues`, so adding `seo:robots` to it widens a published return
(`check:release-intent`, `contract-changed-without-deprecation`; the reason spec 220's PR-1 left it
alone — see the doc block of `FieldPath` on `integration/220-page-robots-canonical`). A type 216 ships
closed to five fields would put PR-6 in the same position. A template-literal family is not a closed
set under D-302 (`specs/conventions/contract-surface.md` § *Closed sets*), and a `Record<string, …>`
gains keys without a type change. Keeping the functions in `seo` keeps the checks with the owner of
the values (Principle I) while the data a consumer needs is a contract (Principle II).
**Alternatives rejected**: *widen `FieldPath`* — refused by the instrument (requirement 3);
*SEO scoped columns in `columns` and only PR-6's two in a new member* — two code paths for one family,
and PR-6 would have to route its columns; *a column table owned only by `seo` and served through a
port method* — `import_export` validates headers before any port call and with `seo` off, so it needs
the table without a running `seo`; *mark the tables' element union `@extensible`* — there is no closed
set to mark when the types are open from the first release; *one table for both files* — the files
differ in spelling, `NULL` rule and scopes, and the requirement asks for one per file.

## R-15 — Per-cell checks before the save, stored-data lookups in batches *(2026-12-23, requirements from spec 220)*

**Decision**:
- One check function per column, `SeoColumnCheck` (`contracts/ports.md` §11.2): `needs(cell)` names
  the pages whose existence the cell's check needs (pure; 216's five columns need none), and
  `check(cell, facts)` judges one cell, pure over the batch's facts, and answers
  `{ ok: true, op }` (the op normalised — what is written and what the unchanged compare uses) or
  `{ ok: false, code }`. It never throws for a bad value.
- One runner, `checkSeoCells(bindings, cells, lookup)`: collects every cell's `needs`, groups them by
  page type, calls `SeoPageExistenceLookup(entityType, ids)` **once per page type**, then runs one check
  per cell. The lookup is wired in `seo`'s composition over the owners' read ports' `findByIds`
  (`catalogProductReadPort`, `catalogCategoryReadPort`, `cmsPageReadPort`).
- **Sheet**: `seo`'s import service runs the runner per batch of 1 000 rows (the batch it already
  resolves keys in).
- **Products file**: `seoProductMetaWritePort` gains `checkCells(input)` (additive method). `catalog`'s
  `importProducts` calls it **once per call** for every SEO cell of the call's rows, before any row's
  Command and on the dry run alike; a refused cell becomes a field error with the check's code and is
  left out of the row's cells, and the accepted cells carry the normalised op. The products adapter
  hands rows to `importProducts` in calls of at most 1 000 rows instead of one row per call — each row
  keeps its own Command and transaction (the port's doc block already says so), so per-product
  atomicity is unchanged; only the batching of reads changes.
- The SEO cells' refusals travel in `catalog`'s internal import result, not in
  `ProductScopedWriteResult.refused`, whose `code` is the closed set `ProductScopedWriteRefusalCode`
  read by `applyScopedValues` callers; `BulkImportReport.fieldErrors[].code` is already `string`.
- `applyWithin` keeps its own checks as the defence: a value that passes the check but fails at the
  write (a canonical target deleted in between) refuses that product's Command — a row error, as any
  other write-time refusal (FR-061).

**Rationale**: the save validates a whole body and refuses it on the first bad value (220's
`applyWithin` throws `422` for the call); an import must refuse cells, not rows. A pure check over
pre-fetched facts makes "one lookup per page type per batch" structural rather than a discipline, and
lets the dry run and the run share the same answers. Batching `importProducts` calls is what gives
`catalog` a batch to look up for; per-row calls would make the requirement unmeetable without a cache.
**Alternatives rejected**: *call `applyWithin` per cell* — one Command write per cell and still one
lookup per cell; *check in the products adapter through a `seo` port* — a second `seo` edge on
`import_export`, and `catalog`'s writer would still need the same check as its defence; *a per-row
`checkCells` call* — 30 000 rows × 3 page types = 90 000 lookups for SC-001; *a cache of existence
answers in `seo`* — stale across a long import and unbounded; *throwing from `check`* — would make one
bad cell abort the batch.

## R-16 — The whole override row: removal, audit, undo, round trip *(2026-12-23, requirements from spec 220)*

**Decision**: every whole-row rule of 216 goes through three functions owned by `seo` beside
`seoMetaOverrideAuditState` in `packages/modules/seo/src/backend/commands/seo-meta-override.commands.ts`
(`data-model.md` §8):
- `seoMetaOverrideHoldsNothing(state)` — every key of the state other than the four address keys is
  `null`. It is written over the projection, not over a list of columns, so spec 220's widening of
  `seoMetaOverrideAuditState` (`robots`, `canonical`) is covered the moment it merges, in either order.
- `changedSeoMetaKeys(before, after)` — the value keys whose values differ; an absent key reads as
  `null`, so an item recorded before a column existed does not differ from a row that holds nothing in
  it.
- `applySeoMetaOverrideState(row, state)` — the inverse of the projection: writes every value key of a
  state onto an entity row (spec 220's PR-1 owns the `canonical` key's mapping onto its four columns,
  `applyCanonical`). Used by the sheet import to write a row and by the undo to restore one.

The sheet import loads whole entity rows, computes `after` = `before` with the checked cells applied,
and decides by the states: `after` equal to `before` ⇒ `unchanged` (never removed, even if it holds
nothing); changed and `seoMetaOverrideHoldsNothing(after)` ⇒ `removed`; otherwise created or updated,
writing only through `applySeoMetaOverrideState`, so a column the row did not name keeps its value. The
items' `before` / `after` are the projection as returned, address included (FR-065). The products file
needs no new rule: `seo`'s write port decides product-row removal over the whole row
(`planSeoProductRowWrite`), and its exports list every stored row (FR-064).

A guard test enumerates the value properties of `SeoMetaOverride` from the ORM metadata and fails when
one is not represented in both the projection and its inverse — so whichever of 216 and 220 merges
second cannot silently drop a directive on import or undo.

**Rationale**: the requirement's premise is "a row can hold only robots or canonical". On 216's base no
such column exists, and 220's PR-1 is not yet on `master`; a rule written over the five fields would be
wrong the day 220 lands. Deriving from the projection that 220 already widened makes 216 correct in
both merge orders; the guard test turns the one remaining manual step (the inverse) into a red test.
**Alternatives rejected**: *a list of value columns in 216* — goes stale on 220's merge; *wait for 220's
PR-1 before PR-3* — couples a release-gated PR to a second feature for no gain; *store only the five
fields in the items and let undo leave the rest* — an undo would then leave a directive the import
removed together with its row; *treat a key missing from an old item as "leave the column alone"* — a
column set after the import would be kept by an undo that restores a row the import created, which
`applyUndo`'s conflict check already reports as changed since; reading absence as `null` is the
consistent rule.

**Testing on 216's base**: with no directive column to hold, the whole-row tests inject a **reduced
column table** (the sheet without `ogImageUrl`, the products table likewise), so a stored `ogImageUrl`
plays the part of "a value the file has no column for". The same code paths then carry robots and
canonical once 220 is on the base; the real-column cases are a conditional task of PR-3 (T124) or,
if 220 lands later, part of spec 220's T070.

## R-17 — Which rows changed directives: the change list and its announcers *(2026-12-23, requirements from spec 220)*

**Decision**: the sheet's import Command and its revert Command collect, for every override they
create, update, remove or restore, a `SeoMetaRowChange` — the override id, its address, the whole
`before` and `after` states and `changedKeys` (R-16). After their writes, inside `run`, they hand the
list to every **announcer** composed into them (`SeoMetaRowChangeAnnouncer[]`, `contracts/ports.md`
§7). An announcer emits on the event bus, which buffers in the Command's scope and dispatches on commit
only, as spec 220's `AnnounceSeoPageDirectives` already does. 216 composes one announcer: the pages
changed, through `SEO_META_CHANGED_EVENT` (the editor's signal, issue #2688), in events of at most
`SEO_META_CHANGED_MAX_TARGETS`. Spec 220's PR-6 appends a second one, in `seo`'s composition: the
changes whose `changedKeys` include `robots` or `canonical`, the pages naming them found in one
reverse-lookup query per page type per batch, announced with `SEO_PAGE_DIRECTIVES_CHANGED_EVENT` in
events of at most `SEO_PAGE_DIRECTIVES_CHANGED_MAX_TARGETS`.
**Rationale**: "which pages changed" cannot say whether a directive moved; the Commands already hold
both states, so the list costs nothing and lets each signal pick its rows. A list of announcers keeps
220's event out of 216's code while 216 is built on a base where it does not exist.
**Alternatives rejected**: *announce every changed page as a directive change* — the sitemap work of
OQ-7 for the sheet; *a `directives_changed` column on the items* — derivable from the states, and
undo needs the states anyway; *one announcer hard-wired in the Command* — PR-6 would edit 216's
Command; *the Command's single `event`* — one event per Command cannot carry more than one batch.
