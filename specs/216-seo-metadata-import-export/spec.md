# Feature Specification: Bulk import and export of SEO metadata

**Feature Branch**: `feat/216-seo-metadata-import-export`
**Created**: 2026-12-17
**Status**: Draft — owner approved the scope on 2026-12-17 (issue #2673); questions below proceed on
their recommendations
**Input**: GitHub issue endora-commerce/endora-commerce#2673 — "Bulk import and export of SEO
metadata": `seo:*` columns in the products file, a sheet for category and CMS page SEO overrides,
an operator-profile opt-in.

**Siblings**: spec 213 (URL redirects, `specs/213-url-redirects/`), spec 214 (category URL keys,
`specs/214-category-url-keys/`), spec 215 (product reviews, `specs/215-product-reviews/`). This
feature reuses 214's scoped column grammar and identity rule (rows matched by `id`, the export
writes `id`) and 213's import model (dry run, per-row refusals, one audited Command, undo as a
whole). It does not touch URL keys (214's) or redirects (213's).

## Terms

- **SEO metadata** — the five values the `seo` module stores per page: *title*, *description*,
  *Open Graph title*, *Open Graph description* and *Open Graph image URL*. Robots directives are a
  per-sales-channel setting and canonical addresses are derived from URL keys; neither is stored
  per page, so neither is SEO metadata here (Questions for the owner, OQ-3).
- **Product scopes** — a product's SEO value sits at **Global**, **Channel** or
  **Channel × language**; a scope without its own value inherits the next one up, and the product
  page falls back to its name and description when no scope holds one.
- **Language override** — a category's or CMS page's SEO value sits at a **language** and applies in
  every sales channel.
- **Products file** — the products CSV of the import/export centre.
- **SEO sheet** — the new CSV entity of the import/export centre for category and CMS page SEO
  overrides.
- **Import profile** — the named settings a products import always runs with (today: how source
  locales map onto channels and languages).

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Migrate hand-written product SEO from the previous shop (Priority: P1)

A merchant moving from Magento 2 has meta titles and descriptions per store view for 30 000 SKUs.
The operator creates an import profile named *Magento migration*, ticks **Allow SEO metadata
columns**, uploads a products file with `seo:title@pl_retail/pl-PL`, `seo:description@pl_retail/pl-PL`
and so on, reads the dry run, and applies it.

**Why this priority**: it is the request's reason to exist — today the only way in is a script
calling the admin API product by product.

**Independent Test**: import a products file with `seo:*` columns at all three scopes through an
opted-in profile; open a product's SEO section in the product editor at each scope and see the
imported values; read the audit log.

**Acceptance Scenarios**:

1. **Given** an opted-in profile and a file with `seo:title`, `seo:title@<channel>` and
   `seo:title@<channel>/<language>` columns, **When** it is dry-run, **Then** the report counts the
   rows that would be imported, counts `NULL` and `INHERIT` cells per SEO column like every other
   column, lists refused cells, and nothing is written.
2. **Given** the same file, **When** it is applied, **Then** each product's SEO values are stored at
   the named scopes, each product's change is one audit entry naming its SEO cells, and the
   product's change announcement names `seo` among the changed fields.
3. **Given** a cell `INHERIT` at a Channel or Channel × language column, **When** applied, **Then**
   the product's own value there is removed and the scope inherits again; **given** `NULL`, **then**
   the scope holds a deliberately empty value and the product page uses its derived text there.
4. **Given** a title longer than 60 characters or a description longer than 160, **When** the file
   is dry-run or applied, **Then** the value is accepted and the report warns, per column, how many
   rows search engines will probably shorten — never refused for it.
5. **Given** a title over 160 characters, a description over 400, or an Open Graph image URL that is
   not an `http(s)` address or a path starting with a single `/`, **When** imported, **Then** that
   cell is refused and named in the report; the row's other cells apply.
6. **Given** a column `seo:title@<channel>/<language>` for a product not sold in that channel, or a
   language the channel does not offer, **Then** the cell is refused for that product exactly as a
   `name` cell at that scope is.
7. **Given** source-locale columns such as `seo:title[pl_PL]`, **When** imported with a profile that
   maps `pl_PL`, **Then** the values land at the scopes the profile names, as for `name[pl_PL]`.

---

### User Story 2 — Take product SEO out, and put the same file back (Priority: P1)

A merchant leaving the platform, or an agency rewriting meta texts in a spreadsheet, exports the
products file and gets every product's own SEO values; re-importing the file unchanged changes
nothing.

**Why this priority**: the export half of the promise "you can take your redirects, URLs and SEO
data with you"; without a lossless round trip the import is a one-way door.

**Independent Test**: export, import the same file unchanged with any profile, and compare: no
product changed, no audit entry written.

**Acceptance Scenarios**:

1. **Given** products holding own SEO values at Global, Channel and Channel × language, **When** the
   products file is exported, **Then** it carries one `seo:<field>`, `seo:<field>@<channel>` or
   `seo:<field>@<channel>/<language>` column wherever any product holds an own value, with the value,
   `NULL` for a deliberately empty one and `INHERIT` where that product inherits.
2. **Given** that file, **When** it is imported unchanged — with an opted-in profile or not —
   **Then** no product is changed, no audit entry is written and no change announcement is sent.
3. **Given** a value starting with `=`, `+`, `-` or `@`, **When** exported, **Then** the spreadsheet
   guard is applied and removed again on import, as for the other text columns.
4. **Given** an own value at a channel the product has since left, or at a language the channel no
   longer offers, **Then** it is not exported (it could not be re-imported there).

---

### User Story 3 — A recurring file sync never overwrites hand-written SEO (Priority: P1)

The same shop imports a PIM export every night through a profile named *PIM nightly*, which does not
allow SEO columns. One night the PIM file starts carrying `seo:title` columns.

**Why this priority**: SEO texts are written by hand, often over years; the issue makes it a
condition of the feature that a recurring synchronisation cannot silently overwrite them.

**Independent Test**: import a file with changed `seo:*` cells through a profile without the opt-in
and verify that no SEO value changed and the report says the columns were ignored.

**Acceptance Scenarios**:

1. **Given** a profile without the opt-in and a file with `seo:*` columns, **When** it is dry-run or
   applied, **Then** no SEO value is written, the rest of the file applies as before, and the report
   carries one warning naming the ignored SEO columns and how many non-empty cells they held
   [OQ-2].
2. **Given** a PIM connector writing products through the platform's integration write, **When** it
   sends SEO cells, **Then** each is refused as not supported, exactly as today.
3. **Given** an operator who ticks or unticks **Allow SEO metadata columns** on a profile, **Then**
   the change is recorded in the audit log with who made it and when, like any other profile change.

---

### User Story 4 — Category and CMS page SEO in one sheet (Priority: P2)

An operator exports the **SEO metadata** entity from the import/export centre: one row per category
or CMS page and language that holds an override. The operator edits the texts in a spreadsheet,
dry-runs the file, fixes two refused rows and applies it.

**Why this priority**: completes the "SEO data" half of the promise for the pages that are not
products; categories carry the most valuable landing-page texts after products.

**Independent Test**: export the sheet, change values, add a row for a category by its URL key, dry
run, apply, export again and compare.

**Acceptance Scenarios**:

1. **Given** categories and CMS pages with overrides in two languages, **When** the SEO sheet is
   exported, **Then** each override is one row naming the page type, its `id`, its key (the
   category's Global URL key, the CMS page's path), the language and the five values.
2. **Given** a row with an `id`, **When** imported, **Then** it is matched by `id`; a `key` that
   names a different page only adds a warning to that row (the `id` wins). **Given** a row without
   an `id`, **then** it is matched by type and key; a key naming no live page, or more than one, is
   refused for that row.
3. **Given** a cell `INHERIT`, **Then** the field's override is removed and the page uses its derived
   value in that language; when every field of the override is removed, the override is removed.
   **Given** `NULL`, **then** that cell is refused — a category or CMS page has no deliberately empty
   value.
4. **Given** the same page and language on two rows, **Then** both rows are refused as duplicates.
5. **Given** a row of type `product`, **Then** it is refused with a sentence saying product SEO
   travels in the products file.
6. **Given** a file of valid and refused rows, **When** applied, **Then** the valid rows are written
   in one audited operation, the refused rows are listed with their reasons, and re-uploading the
   corrected rows alone is safe.
7. **Given** a language no sales channel offers, **Then** the row is written and warned about.
8. **Given** the exported sheet, **When** it is imported unchanged, **Then** every row is reported
   unchanged, nothing is written and no audit entry or import record is created.

---

### User Story 5 — Undo an SEO sheet import (Priority: P2)

An operator applies an SEO sheet built from the wrong spreadsheet tab. On the SEO screen they open
**Recent imports** and choose **Undo import**.

**Why this priority**: one file can rewrite thousands of hand-written texts; there is no other way
back, because the SEO overrides have no per-change undo.

**Independent Test**: apply a sheet that creates, changes and removes overrides; edit one of them in
the admin; undo; verify the restored state and the reported conflict.

**Acceptance Scenarios**:

1. **Given** an applied import, **When** it is undone, **Then** every override it created is removed,
   every override it changed is restored and every override it removed is recreated.
2. **Given** an override changed by someone after the import, **When** the import is undone, **Then**
   that override is left as it is and listed as a conflict; the rest is undone.
3. **Given** an import already undone, or older than the most recent 20 imports, **When** undo is
   asked for, **Then** it is refused with a sentence saying the import can no longer be undone
   [OQ-5].
4. **Given** an undo, **Then** it is one audit entry naming the import and the counts.

---

### User Story 6 — SEO switched off (Priority: P3)

An operator switches the `seo` module off on the platform modules screen.

**Why this priority**: required of every switchable module (Principle XVII).

**Independent Test**: with `seo` off, export and import products files with and without SEO columns,
open the import/export centre and the import profile dialog.

**Acceptance Scenarios**:

1. **Given** `seo` is off, **When** the products file is exported, **Then** it carries no `seo:*`
   column.
2. **Given** `seo` is off, **When** a products file with a `seo:*` column is imported, **Then** the
   whole file is refused, naming the columns and saying SEO is switched off; nothing is written.
3. **Given** `seo` is off, **Then** the centre does not offer the SEO sheet, and an import or export
   naming it is answered as for an unknown entity; the import history and undo answer that the
   module is disabled.
4. **Given** `seo` is off, **Then** the profile dialog hides **Allow SEO metadata columns** and every
   profile keeps its stored choice; switching `seo` back on shows it again unchanged.
5. **Given** `seo` is switched back on, **Then** every override, import record and undo state is as
   it was.

### Edge Cases

- A products file whose `seo:*` header names an unknown channel, a language the channel does not
  offer, or the same column twice: the whole file is refused, as for any other column.
- `robots`, `canonical` or `seo:robots` columns: not columns of either file; the whole file is
  refused as for any unknown column (OQ-3).
- A products row writing the same SEO field through a scope column and a mapped source-locale
  column: the row is refused, as for other fields.
- A category that is inactive or deleted, or a CMS page that is deleted: its row is refused as not
  found, and its overrides are not exported.
- A file of more than 50 000 rows or 10 MiB: refused as a whole, before anything is written.
- An SEO sheet row naming a category key that more than one live category holds (possible before
  spec 214's uniqueness reaches the instance): refused as ambiguous; the export's `id` avoids it.
- An admin edit of an override while an SEO sheet import runs: the later write wins; an undo then
  reports that override as a conflict.
- The language spelling: a row's language matches an existing override case-insensitively and keeps
  the stored spelling; a new override takes a sales channel's spelling of that language when one
  offers it, otherwise the file's.

## Requirements *(mandatory)*

### Functional Requirements

**Products file — columns and values**

- **FR-001**: The products file MUST accept the columns `seo:title`, `seo:description`,
  `seo:ogTitle`, `seo:ogDescription` and `seo:ogImageUrl` at Global (`seo:<field>`), Channel
  (`seo:<field>@<channel code>`) and Channel × language (`seo:<field>@<channel code>/<language>`),
  and as source-locale columns (`seo:<field>[<locale>]`, `seo:<field>[<locale>|<source channel>]`)
  mapped by the run's profile — the grammar every other scoped product field uses.
- **FR-002**: SEO cells MUST use the products file's cell values: empty = no change, `NULL` = the
  deliberately empty value, `INHERIT` = remove the own value (refused at Global), `\NULL` and
  `\INHERIT` = the texts, and the spreadsheet guard both ways.
- **FR-003**: An SEO cell MUST be validated exactly as the product editor validates the same value:
  title and Open Graph title at most 160 characters, description and Open Graph description at most
  400, the image URL at most 2 048 characters and an `http(s)` address without credentials or a
  path starting with a single `/` [OQ-4]; a channel the product is not sold in or a language the
  channel does not offer refuses the cell. A refused cell MUST be reported with its row and column,
  and the row's other cells MUST apply.
- **FR-004**: A title longer than 60 characters and a description longer than 160 MUST be accepted
  and reported as a warning per column with the number of rows (and the first 20 row numbers) —
  the dry run and the import alike.
- **FR-005**: Each product row's SEO cells MUST be written in the same audited operation as the
  row's other cells; the audit entry MUST name each SEO cell by field and scope with its value
  before and after, and the product change announcement MUST name `seo` among the changed fields
  when an SEO value changed.
- **FR-006**: An SEO cell whose value equals what the scope already holds MUST write nothing; a row
  whose every cell is unchanged MUST write, audit and announce nothing.
- **FR-007**: The dry run MUST validate SEO cells as the import does, count `NULL` and `INHERIT` SEO
  cells per column, and write nothing.

**Products file — who may write SEO**

- **FR-010**: An import profile MUST carry the choice **Allow SEO metadata columns**, off by default
  and off for every existing profile after the upgrade.
- **FR-011**: A products import through a profile without the choice MUST write no SEO value; the
  file's SEO columns MUST be ignored and the report MUST carry one warning naming them and counting
  their non-empty cells [OQ-2].
- **FR-012**: Turning the choice on or off MUST be an audited change of the profile, permitted to
  whoever may edit profiles.
- **FR-013**: The platform's integration write for PIM connectors MUST keep refusing SEO cells as
  not supported.

**Products file — export**

- **FR-015**: The products export MUST write one SEO column per field and scope at which any product
  holds an own value, each product's own value there, `NULL` for a deliberately empty one and
  `INHERIT` where it inherits; Global SEO columns follow the fixed columns, then the scoped ones in
  the existing column order.
- **FR-016**: Own values at a channel the product has left or a language the channel no longer
  offers MUST NOT be exported.
- **FR-017**: Importing an exported products file unchanged MUST write nothing (US2).

**SEO sheet**

- **FR-020**: The import/export centre MUST offer an **SEO metadata** entity whose file holds one row
  per category or CMS page and language with an override, with the columns `entity_type`, `id`,
  `key`, `language`, `title`, `description`, `ogTitle`, `ogDescription`, `ogImageUrl`.
- **FR-021**: The export MUST always write `id`; `key` MUST be the category's Global URL key or the
  CMS page's path; only overrides of live, active categories and existing CMS pages MUST be
  exported.
- **FR-022**: An import row MUST be matched by `id` when present (the `id` wins over a differing
  `key`, which adds a row warning), otherwise by `entity_type` and `key`; an unknown `id`, a key
  naming no live page or several, a missing `language`, a `product` row and a duplicate page and
  language in the file MUST each refuse the row.
- **FR-023**: Values MUST follow FR-002 (except that `NULL` is refused: these pages have no
  deliberately empty value) and FR-003's lengths and image URL rule; FR-004's warnings MUST apply.
- **FR-024**: `INHERIT` MUST remove that field's override; an override left with no field MUST be
  removed.
- **FR-025**: The dry run MUST report per row whether it would create, update, leave unchanged or
  remove an override, or refuse it with a reason, and counts of each; nothing is written.
- **FR-026**: An applied import MUST write every accepted row in one audited operation recording the
  counts, MUST skip refused rows, and MUST create no record when nothing changed.
- **FR-027**: A header naming an unknown column, two columns naming the same field, more than 50 000
  rows or a body over 10 MiB MUST refuse the whole file.
- **FR-028**: Export and import of the SEO sheet MUST require the permission the SEO screen's own
  editor requires for the same overrides [OQ-6].

**Undo**

- **FR-030**: The SEO screen MUST list the 20 most recent SEO sheet imports with when, who, the
  counts and whether each can still be undone.
- **FR-031**: Undoing an import MUST restore every override it created, changed or removed, except
  overrides changed since, which MUST be left as they are and listed as conflicts; it MUST be one
  audited operation.
- **FR-032**: An import already undone, or no longer among the 20 most recent, MUST refuse undo with
  a translated sentence [OQ-5].
- **FR-033**: Products file imports have no whole-import undo [OQ-5]; the documentation MUST advise
  exporting the products file before an SEO migration import.

**Switched off**

- **FR-040**: With `seo` off the products export MUST carry no SEO column, and a products import
  whose header names an SEO column MUST be refused as a whole with a sentence naming the columns.
- **FR-041**: With `seo` off the SEO sheet MUST not be offered, and import, export, the import list
  and undo MUST answer as for an absent module; nothing stored MUST be changed or deleted.
- **FR-042**: With `seo` off the profile dialog MUST hide the SEO choice and keep each profile's
  stored value.

**Cross-cutting**

- **FR-050**: Every new user-facing string — the profile choice and its help text, the warnings, the
  refusal sentences, the entity's name, the Recent imports section — MUST ship in English and Polish.
- **FR-051**: The import/export centre and the SEO screen MUST stay reachable from the command
  palette, and their palette entries MUST be found by "SEO import", "SEO export" and "meta".
- **FR-052**: The documentation of the import/export centre and of SEO MUST describe the columns,
  the profile choice, the sheet, undo, the off state and a Magento 2 mapping, in English and
  Polish; the release's upgrade note MUST say that existing profiles do not write SEO until the
  choice is ticked, and that the products export now carries SEO columns.
- **FR-053**: The documentation MUST state, until the storefront serves them, that category and CMS
  page SEO overrides are stored and editable but not yet rendered on the storefront [OQ-1].

### Key Entities

- **SEO metadata override** (existing, `seo`) — one page's SEO values at one scope; for a product
  Global, Channel or Channel × language, for a category or CMS page a language.
- **Import profile** (existing, `import_export`) — gains **Allow SEO metadata columns**.
- **SEO sheet import** (new, `seo`) — one applied SEO sheet: when, who (in the audit log), counts,
  what each touched override held before and after (for undo), undo status.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An operator migrates meta titles and descriptions for 30 000 products in two languages
  with one products file and no script, dry run and apply each finishing within 15 minutes.
- **SC-002**: Exporting the products file and the SEO sheet and importing both unchanged changes
  zero values and writes zero audit entries, on a catalogue of 50 000 products.
- **SC-003**: A dry run and an apply of a 50 000-row SEO sheet each complete within 60 seconds.
- **SC-004**: Through a profile without the opt-in, 0 SEO values change, whatever the file holds.
- **SC-005**: Undoing an SEO sheet import restores 100 % of the overrides not changed since, and
  reports every one that was.
- **SC-006**: With `seo` switched off, no SEO column, entity or control is offered anywhere, and no
  stored SEO value, profile choice or import record is lost when it is switched back on.

## Assumptions

- Spec 214's Global URL key is a category's `slug`; the sheet's category `key` is that value. Until
  214's uniqueness is on the instance, a key held by several live categories is refused as
  ambiguous rather than guessed.
- A CMS page is keyed by its path (the address its default language serves), as spec 213 keys a
  CMS page target.
- The products file's limits (50 000 rows, 500 columns, 10 MiB) are unchanged; SEO columns count
  towards the 500.
- No new permission code: the products file stays on `catalog:read` / `catalog:write`; the SEO sheet
  follows the SEO screen's editor (`catalog:write`) [OQ-6].
- No new setting: the limits and the undo depth are constants, not operator configuration.

## Out of scope

- Per-page robots directives and canonical overrides (OQ-3).
- URL keys (spec 214) and redirects (spec 213).
- Serving category and CMS page overrides on the storefront, and the meta-tag resolver's language
  walk for them (OQ-1 — found while designing this feature; proposed as separate issues).
- CMS pages' own meta title and description fields, which `cms` stores on the page.
- An undo for products file imports (OQ-5).

## Questions for the owner

Each question proceeds on its recommendation; tasks that depend on it are tagged `[OQ-n]` in
`tasks.md`.

- **OQ-1 — Category and CMS page overrides are stored but not rendered.** Reading the code for this
  design: the storefront's category page sets its title from the category name and never asks `seo`
  (`storefront/app/(catalog)/c/[slug]/page.tsx`), the CMS page uses the page's own meta fields
  (`storefront/app/(content)/[...slug]/page.tsx`), and since feature 174 the meta-tag resolver's walk
  for a category or CMS page looks only for a row with neither channel nor language, which these
  pages never have (`packages/modules/seo/src/backend/services/meta-tag-resolver.service.ts`,
  `scopeChain` with `walkSeoScopes(rows, null, locale, …)`), so the admin editor's *resolved* value
  ignores the override too. Importing them is still worth having (portability, migration), but an
  operator will expect them to show.
  **Recommendation**: ship the sheet as specified; open two issues — the resolver walk (a defect,
  `seo`) and storefront rendering of category and CMS overrides (a feature, `seo` + `catalog` +
  `cms` + storefront); state the limitation in the docs until they land (FR-053).
- **OQ-2 — A profile without the opt-in and a file with SEO columns.** (a) ignore the columns with
  one warning; (b) refuse the whole file; (c) refuse only cells that would change a value.
  **Recommendation (a)**: it never overwrites, keeps today's round trip of an exported file working
  through every existing profile (the export now carries SEO columns — (b) would refuse every such
  re-import), and the always-first dry run shows the warning. (c) needs a second compare path for
  one family of cells and tells a nightly sync's operator the same thing every night as an error.
- **OQ-3 — Robots and canonical per page.** The issue's wider wording mentions them; `seo` stores no
  per-page robots or canonical value (robots is a per-channel setting, canonical addresses come from
  URL keys). **Recommendation**: out of scope; if per-page `noindex` is wanted it is a feature of its
  own (storage, resolver, storefront), and the sheet can gain the column additively then.
- **OQ-4 — Open Graph image paths on products.** The issue says an `ogImageUrl` may be `http(s)` or a
  single-`/` path — true of `seo`'s write port and of the category/CMS editor, but the product
  editor's save schema accepts `http(s)` only (`httpUrlSchema` in
  `packages/contracts/src/product-scoped-values.ts`), and the import reuses that schema.
  **Recommendation**: widen the product save schema to the shared rule (`ogImageUrlSchema`, which
  already refuses credentials) in this feature — a compatible widening, one rule everywhere.
- **OQ-5 — Undo scope and depth.** **Recommendation**: undo the SEO sheet as a whole (as spec 213
  does for redirects), keep the undo state of the 20 most recent imports; no undo for the products
  file, whose import applies one product at a time with no import record today — adding one only for
  SEO cells would undo half a row.
- **OQ-6 — The SEO sheet's permission.** The SEO screen gates category and CMS overrides behind
  `catalog:write` for reading and writing (`GET`/`PUT /api/v1/admin/seo/meta/:entityType/:entityId`).
  **Recommendation**: `catalog:write` for both export and import of the sheet — the centre opens
  nothing the owning screen does not; a read-only role is a later change to both together.
