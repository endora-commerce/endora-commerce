# Feature Specification: Bulk import and export of SEO metadata

**Feature Branch**: `feat/216-seo-metadata-import-export`
**Created**: 2026-12-17
**Status**: Draft — owner approved the scope on 2026-12-17 (issue #2673); open questions ruled
2026-12-17 (§ *Rulings*). The category/CMS sheet is release-gated on bug issues #2687 and #2688 (ruling OQ-1 as amended);
the products file half is not. Amended 2026-12-23 before any code was written, for the
requirements spec 220 raised (§ *Both files — columns, checks and later columns*, FR-060 – FR-067;
each amended passage carries the note "(2026-12-23, requirements from spec 220)").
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
  per page, so neither is SEO metadata here (ruling OQ-3; per-page robots and canonical are feature issue #2689).
  *(2026-12-23, requirements from spec 220)*: spec 220 (`specs/220-page-robots-canonical/`) stores a
  per-page robots directive and canonical override **on the same override** as the five values. They
  stay outside 216's own columns; spec 220's PR-6 adds them to both files as later columns
  (FR-060). Every rule of 216 that judges an override — whether it is removed, what is audited and
  restored, what an unchanged file changes — looks at **everything the override holds**, not only at
  the five values (FR-063 – FR-066).
- **Later column** *(2026-12-23, requirements from spec 220)* — a value column another feature adds to
  one of the two files after 216 ships (spec 220's `robots` and `canonical`). 216 defines each file's
  columns in one place so a later column is read, checked, exported and opted in without a change to
  216's behaviour (FR-060).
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
   products file is exported with its SEO columns asked for (`?columns=all` or `?columns=seo`; the
   default export is catalog-only and unchanged, ruling of 2026-12-23), **Then** it carries one `seo:<field>`, `seo:<field>@<channel>` or
   `seo:<field>@<channel>/<language>` column wherever any product holds an own value, with the value,
   `NULL` for a deliberately empty one, `INHERIT` where that product inherits at a Channel or
   Channel × language column, and an empty cell where it holds no Global value.
2. **Given** that file, **When** it is imported unchanged — with an opted-in profile or not —
   **Then** no product is changed, no audit entry is written and no change announcement is sent.
3. **Given** a value starting with `=`, `+`, `-` or `@`, **When** exported, **Then** the spreadsheet
   guard is applied and removed again on import, as for the other text columns.
4. **Given** an own value at a channel the product has since left, or at a language the channel no
   longer offers, **Then** it is not exported (it could not be re-imported there).
5. *(2026-12-23, requirements from spec 220)* **Given** a product scope whose override holds only a
   value of a later column (for example only a robots directive) or a value the file has no column
   for, **When** the products file is exported and imported unchanged, **Then** that value is
   unchanged, the override is not removed, and no audit entry or announcement is written (FR-064).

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
   carries one warning naming the ignored SEO columns, how many non-empty cells they held, and
   the profile setting *Allow SEO metadata columns* that would allow them.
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
   category's Global URL key, the CMS page's slug), the language and the five values — for every
   category that is not deleted (active or not) and every CMS page that exists.
2. **Given** a row with an `id`, **When** imported, **Then** it is matched by `id`; a `key` that
   names a different page only adds a warning to that row (the `id` wins). **Given** a row without
   an `id`, **then** it is matched by type and key; a key naming no page, or more than one, is
   refused for that row. An `id` is looked up within the row's type.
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
   **Given** a language the SEO editor accepts (for example `es-419` or `zh-Hant`), **then** the sheet
   accepts it too, and two overrides of one page whose languages differ only in letter case
   (`pl-PL`, `pl-pl`) export as two rows and re-import unchanged.
8. **Given** the exported sheet, **When** it is imported unchanged, **Then** every row is reported
   unchanged, nothing is written and no audit entry or import record is created.
9. *(2026-12-23, requirements from spec 220)* **Given** an override that holds a title and a stored
   *noindex* robots directive, **When** a row sets the title to `INHERIT`, **Then** the override keeps
   the directive and is reported `updated`, not `removed`; **given** an override that holds only a
   directive, **then** the export lists it and an unchanged re-import reports it `unchanged` (FR-063,
   FR-064).
10. *(2026-12-23, requirements from spec 220)* **Given** a row with one refused cell, **Then** the
    report names that cell and its reason, and the row's other cells are applied (FR-061).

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
   every override it changed is restored and every override it removed is recreated. An override it
   created that somebody has deleted since already holds its pre-import state and counts as undone.
2. **Given** an override changed by someone after the import — edited, deleted after an update, or
   (for one the import removed) re-created at the same page and language — **When** the import is
   undone, **Then** that override is left as it is and listed as a conflict; the rest is undone.
3. **Given** an import already undone, or older than the most recent 20 imports, **When** undo is
   asked for, **Then** it is refused with a sentence saying the import can no longer be undone.
4. **Given** an undo, **Then** it is one audit entry naming the import and the counts.
5. *(2026-12-23, requirements from spec 220)* **Given** an import that changed or removed an override
   holding values outside the sheet's columns (a robots directive, a canonical override), **When** it is
   undone, **Then** the override is restored with **every** value it held before the import, those
   included (FR-065).

---

### User Story 6 — SEO switched off (Priority: P3)

An operator switches the `seo` module off on the platform modules screen.

**Why this priority**: required of every switchable module (Principle XVII).

**Independent Test**: with `seo` off, export and import products files with and without SEO columns,
open the import/export centre and the import profile dialog.

**Acceptance Scenarios**:

1. **Given** `seo` is off, **When** the products file is exported, **Then** it carries no `seo:*`
   column.
2. **Given** `seo` is off and a profile without the opt-in, **When** a products file with `seo:*`
   columns is imported, **Then** the columns are ignored with the same warning as with `seo` on, and
   the rest of the file applies — a nightly sync keeps working. **Given** a profile **with** the
   opt-in, **then** the whole file is refused, naming the columns and saying SEO is switched off;
   nothing is written.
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
  refused as for any unknown column (ruling OQ-3). *(2026-12-23, requirements from spec 220)*: until
  spec 220's PR-6 adds them as later columns (FR-060); from then on they are columns of both files,
  with spec 220's values and refusals, and `NULL` in them is refused (`not_emptyable`).
- *(2026-12-23, requirements from spec 220)* An override holding values the file has no column for:
  the file neither shows nor changes them; an `INHERIT` in another column never removes the override
  while it still holds such a value (FR-063).
- A products row writing the same SEO field through a scope column and a mapped source-locale
  column: the row is refused, as for other fields.
- A deleted category or CMS page: its row is refused as not found and its overrides are not
  exported. An inactive category is a page like any other here — a migration often sets SEO before a
  category goes live — although the SEO editor refuses it today (feature 068). Consequence: an
  override imported for an inactive category cannot be seen or edited in the admin's SEO editor
  (its `GET` refuses the category too) until the category is activated; meanwhile it is visible in
  the sheet's export, changed or removed through the sheet, and reversible by undo.
- A file of more than 50 000 rows or 10 MiB: refused as a whole (`400 VALIDATION_FAILED` for rows,
  `413` for the body), before anything is written.
- A file that is not UTF-8 (a spreadsheet re-saved in a Windows code page): refused as a whole,
  naming the first row with an undecodable character; nothing is written.
- A products export whose SEO columns would take it over the import's 500-column limit: the full
  export is refused with a sentence offering the two partial exports (catalog columns only, or `sku`
  plus SEO columns only). The catalog-only export is never refused — it is today's file, and an
  instance whose catalog columns alone exceed 500 keeps getting it as today; so is a full export
  that already exceeded 500 columns without SEO.
- A narrowed administrator (product visibility, spec 202): the products file, SEO columns included,
  is refused as today; the SEO sheet carries no product and is allowed.
- An SEO sheet row naming a category key that more than one live category holds (possible before
  spec 214's uniqueness reaches the instance): refused as ambiguous; the export's `id` avoids it.
- An admin edit of an override while an SEO sheet import runs: the later write wins; an undo then
  reports that override as a conflict.
- The language spelling: a row's language matches an existing override of that page with exactly
  that spelling first; otherwise case-insensitively, but only when exactly one override matches; a
  new override takes a sales channel's spelling of that language when one offers it, otherwise the
  file's. Duplicates are detected on the resolved override.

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
  path starting with a single `/`; a channel the product is not sold in or a language the
  channel does not offer refuses the cell. A refused cell MUST be reported with its row and column,
  and the row's other cells MUST apply. *(2026-12-23, requirements from spec 220)*: the report names
  the cell's reason — `too_long`, `unsafe_url`, `inherit_at_global`, `SCOPE_INVALID` — rather than a
  generic `invalid` (FR-061).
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
  file's SEO columns MUST be ignored and the report MUST carry one warning naming them, counting
  their non-empty cells and naming the profile setting that would allow them.
- **FR-012**: Turning the choice on or off MUST be an audited change of the profile, permitted to
  whoever may edit profiles.
- **FR-013**: The platform's integration write for PIM connectors MUST keep refusing SEO cells as
  not supported.

**Products file — export**

- **FR-015**: A products export that asks for its SEO columns (`?columns=all` or `?columns=seo`; the
  default is `catalog`, which MUST stay byte for byte today's export, ruling of 2026-12-23) MUST
  write one SEO column per field and scope at which any product
  holds an own value, each product's own value there and `NULL` for a deliberately empty one; where
  a product holds none, a Channel or Channel × language cell is `INHERIT` and a **Global** cell is
  **empty** (no change — Global has nothing to inherit from, and the import refuses `INHERIT` there).
  Global SEO columns follow the fixed columns, then the scoped ones in the existing column order.
- **FR-016**: Own values at a channel the product has left or a language the channel no longer
  offers MUST NOT be exported.
- **FR-017**: Importing an exported products file unchanged MUST write nothing (US2).
- **FR-018**: A products export MUST be refused for its width only when its SEO columns take it
  past the import's 500-column limit — that is, when the same file without SEO columns would have
  500 columns or fewer — with a sentence naming the count and offering a catalog-only export and an SEO-only export (`sku` plus
  SEO columns). The catalog-only export is the default (ruling of 2026-12-23); it MUST behave exactly
  as today's export and MUST NOT be refused for its width. An SEO-only export wider than 500 columns MUST be refused the same way.

**SEO sheet**

- **FR-020**: The import/export centre MUST offer an **SEO metadata** entity whose file holds one row
  per category or CMS page and language with an override, with the columns `entity_type`, `id`,
  `key`, `language`, `title`, `description`, `ogTitle`, `ogDescription`, `ogImageUrl`.
  *(2026-12-23, requirements from spec 220)*: one row per stored override of a covered page, whatever
  it holds — an override holding none of these five values is still a row (FR-064); later columns
  follow `ogImageUrl` (FR-060).
- **FR-021**: The export MUST always write `id`; `key` MUST be the category's Global URL key or the
  CMS page's slug; the overrides of every category that is not deleted and every existing CMS page
  MUST be exported. An override of an inactive category MUST be exported and importable even though
  the SEO editor cannot show it until the category is active (Edge Cases).
- **FR-022**: An import row MUST be matched by `id` when present (the `id` wins over a differing
  `key`, which adds a row warning), otherwise by `entity_type` and `key` (a category key compared
  after the URL-key normalisation of spec 214: NFC, lower case); an `id` is looked up within the
  row's `entity_type`. An unknown `id`, a key naming no page or several, a missing or over-long
  `language` (the SEO editor's 2–10 characters), a `product` row and two rows resolving to the same
  override MUST each refuse the row.
- **FR-023**: Values MUST follow FR-002 (except that `NULL` is refused: these pages have no
  deliberately empty value) and FR-003's lengths and image URL rule; FR-004's warnings MUST apply.
- **FR-024**: `INHERIT` MUST remove that field's override; an override left with no field MUST be
  removed. *(2026-12-23, requirements from spec 220)*: "no field" means no value of **any** kind the
  override stores — the five values, spec 220's robots directive and canonical override, and anything
  a later feature stores on it — not only the sheet's columns. An override a row did not change is
  never removed, even if it holds nothing (FR-063).
- **FR-025**: The dry run MUST report per row whether it would create, update, leave unchanged or
  remove an override, or refuse it with a reason, and counts of each; nothing is written.
- **FR-026**: An applied import MUST write every accepted row in one audited operation recording the
  counts, MUST skip refused rows, and MUST create no record when nothing changed.
- **FR-027**: A header naming an unknown column, two columns naming the same field, more than 50 000
  rows, a body over 10 MiB, or a body that is not valid UTF-8 MUST refuse the whole file before
  anything is validated against stored data.
- **FR-028**: Export and import of the SEO sheet MUST require the permission the SEO screen's own
  editor requires for the same overrides.

**Undo**

- **FR-030**: The SEO screen MUST list the 20 most recent SEO sheet imports with when, who, the
  counts and whether each can still be undone.
- **FR-031**: Undoing an import MUST restore every override it created, changed or removed, except
  overrides changed since — including a removed override's page and language taken by a new one —
  which MUST be left as they are and listed as conflicts; it MUST be one audited operation. An override
  whose page was deleted since MUST be left too and listed as `missing`, not counted as restored: no
  deletion of a category or a CMS page can be undone. An undo
  that restored nothing leaves the import undoable, unless every conflict was `missing` (coordinator
  ruling of 2026-12-24: a deleted page never comes back); one that restored anything is final.
  Each listed conflict MUST link to the SEO editor on its page **and language** (coordinator ruling of
  2026-12-23 on the conflict link's language, § *Rulings*).
- **FR-032**: An import already undone, or no longer among the 20 most recent, MUST refuse undo with
  a translated sentence.
- **FR-033**: Products file imports have no whole-import undo; the documentation MUST advise
  exporting the products file before an SEO migration import.

**Switched off**

- **FR-040**: With `seo` off the products export MUST carry no SEO column. A products import whose
  header names SEO columns MUST ignore them with FR-011's warning when its profile has not opted in,
  and MUST be refused as a whole with a sentence naming the columns when it has. Ignored SEO headers
  MUST still pass the header grammar (channel, language, duplicates), so a file's validity does not
  depend on the opt-in.
- **FR-041**: With `seo` off the SEO sheet MUST not be offered, and import, export, the import list
  and undo MUST answer as for an absent module; nothing stored MUST be changed or deleted.
- **FR-042**: With `seo` off the profile dialog MUST hide the SEO choice and keep each profile's
  stored value.

**Encoding, access and side effects**

- **FR-045**: Both files MUST be UTF-8, and imports MUST accept them with or without a UTF-8 byte
  order mark. A body that fails a strict UTF-8 decode MUST be refused as a whole, naming its first
  such CSV row (`code: 'not_utf8'`, `row`); U+FFFD inside a cell is valid UTF-8 and MUST be accepted
  (rulings of 2026-12-23 on review of #2987). The SEO sheet's export MUST begin with one so a spreadsheet opens it in UTF-8. The
  products export MUST begin with one only when its SEO columns are asked for (`?columns=all` or
  `?columns=seo`); its default export carries none, so an existing caller gets today's bytes (ruling
  of 2026-12-23).
- **FR-046**: The products file with SEO columns MUST stay refused to a narrowed administrator
  (spec 202), as the products file is today; the SEO sheet MUST be allowed to them.
- **FR-047**: Every change the SEO sheet import or its undo makes MUST be announced to the
  storefront exactly as the SEO editor's own save of the same override is (bug #2688 defines that
  signal); the sheet MUST have no search effect. A product change that touched only
  SEO MUST NOT trigger a search re-index. *(2026-12-23, requirements from spec 220)*: the earlier
  clause that the sheet has no sitemap effect is withdrawn — an override whose robots directive or
  canonical override changed is announced as spec 220 requires, and that announcement reaches the
  sitemap (FR-066).

**Cross-cutting**

- **FR-050**: Every new user-facing string — the profile choice and its help text, the warnings, the
  refusal sentences, the entity's name, the Recent imports section — MUST ship in English and Polish.
- **FR-051**: The import/export centre and the SEO screen MUST stay reachable from the command
  palette, and their palette entries MUST be found by "SEO import", "SEO export" and "meta".
- **FR-052**: The documentation of the import/export centre and of SEO MUST describe the columns,
  the profile choice, the sheet, undo, the off state and a Magento 2 mapping, in English and
  Polish; the release's upgrade note MUST say that existing profiles do not write SEO until the
  choice is ticked, and that the products export now carries SEO columns.
- **FR-053**: 216's category and CMS page sheet MUST NOT ship in a release before bugs #2687 (the resolver ignores
  language-scoped category and CMS page overrides) and #2688 (the storefront does not render them)
  are fixed on `master` (ruling OQ-1 as amended); the products file half MAY ship earlier, and a
  release carrying it without the fixes MUST NOT promise category or CMS page SEO import. Only if the release gate is waived for a slip MUST the
  documentation state that category and CMS page SEO overrides — imported or entered in the admin —
  are stored but not yet applied.

**Both files — columns, checks and later columns** *(2026-12-23, requirements from spec 220)*

Spec 220's PR-6 adds `robots` and `canonical` to the sheet and `seo:robots`, `seo:canonical` to the
products file. These requirements hold from 216's first release, before PR-6 exists, so that PR-6
adds columns and changes none of 216's behaviour.

- **FR-060**: Each file's SEO value columns MUST be defined in one place per file — the column's
  name, its position, how the export reads the stored value, how an import cell is checked, and
  whether `NULL` is accepted. Every rule of 216 that concerns "the SEO columns" — the header grammar,
  the cell counts, the display-length warnings, the profile opt-in, the off-state handling, the export
  — MUST apply to every column defined there, so a later column needs no other change. Spec 220's
  columns follow `ogImageUrl` in the sheet and the five `seo:*` fields in the products file, at every
  scope, and refuse `NULL` (`not_emptyable`).
- **FR-061**: Every SEO cell of either file MUST be checked on its own before anything of its row is
  written. A refused cell MUST be reported with its row, its column and its reason; it MUST NOT refuse
  the row's other cells, which apply. A check that later fails at the write itself (the stored data
  changed between the check and the write) refuses that one product row or sheet import as today.
- **FR-062**: Checks that need stored data (spec 220's: whether a page a canonical override names
  exists) MUST run in batches of rows, with at most one lookup per page type per batch — never one per
  cell or per row.
- **FR-063**: Whether an override is removed MUST be decided on everything the override stores, not
  only on the file's columns: a row whose `INHERIT` cells clear the file's values MUST keep an
  override that still holds a robots directive, a canonical override or any other stored value. An
  override is removed only when the row changed it and it then holds nothing. This holds for product
  overrides as well, where `seo`'s write rule already decides it.
- **FR-064**: Importing an exported file unchanged MUST change nothing — no value, no removal, no
  audit entry, no import record, no announcement — including for overrides that hold only values of
  later columns or values the file has no column for. The exports MUST therefore list every stored
  override of the pages they cover, whatever it holds, and write each column's value **as stored**
  (a canonical override as written, never the address it resolves to).
- **FR-065**: The SEO sheet's import record and its undo MUST hold each touched override's **whole**
  state before and after — every value it stores, not only the sheet's columns — as `seo` records the
  override in its own audit entries; an undo MUST restore that whole state. A value added to the
  override after the import was recorded counts as empty in that record.
- **FR-066**: The SEO sheet's import and its undo MUST know, per override they changed, which values
  changed — not only which pages — so that overrides whose robots directive or canonical override
  changed announce spec 220's directive change (`SEO_PAGE_DIRECTIVES_CHANGED_EVENT`), and the others
  do not. The products file: `catalog`'s product Command names each SEO field it changed as
  `seo:<field>` in `changedFields`, beside `seo` (OQ-7, ruled B on 2026-12-23).
- **FR-067**: The import profile's **Allow SEO metadata columns** MUST cover every SEO column of the
  products file, spec 220's `seo:robots` and `seo:canonical` included: without it they are ignored
  with FR-011's warning, and while `seo` is off they follow FR-040.

### Key Entities

- **SEO metadata override** (existing, `seo`) — one page's SEO values at one scope; for a product
  Global, Channel or Channel × language, for a category or CMS page a language.
- **Import profile** (existing, `import_export`) — gains **Allow SEO metadata columns**.
- **SEO sheet import** (new, `seo`) — one applied SEO sheet: when, who (in the audit log), counts,
  what each touched override held before and after (for undo), undo status. *(2026-12-23,
  requirements from spec 220)*: "what it held" is the override's whole stored state (FR-065).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An operator migrates meta titles and descriptions for 30 000 products in two languages
  with no script, in files within the import's limits (10 MiB, 50 000 rows, 500 columns — about
  three files of 10 000 products each). A file of 10 000 products in two languages with SEO columns
  applies no slower than the same file without them did on `master` before this feature.
  *(2026-12-24: replaces "dry run and apply of each file within 5 minutes", which no such file met on
  `master` either.)*
  *Measured 2026-12-23, met* (one development machine, one run each; seconds): a name and a description
  in two languages, and the same with a title, a description and a robots directive added in both.

  | File | Where | Check | Apply, creating | Apply, updating |
  | --- | --- | --- | --- | --- |
  | Without SEO columns | `master` before (`beaa89282f`) | 195 | 466 | 501 |
  | Without SEO columns | this feature | 103 | 398 | 389 |
  | With SEO columns | this feature | 111 | 423 | 446 |

  Each product is its own Command and its statements run one after another, no slow one among them.
  `backend/test/perf/import_export/products-seo-import.bench.ts` times a file of SEO columns alone:
  check 120 s, apply 336 and 346 s, the same file again 154 s. The export of 50 000 products takes 1.4 s
  without and 5.5 s with the SEO columns (28.1 MiB, heap at most +231 MB against +136 MB).
- **SC-002**: Exporting the products file and the SEO sheet and importing them unchanged, file by
  file within the import's limits, changes zero values and writes zero audit entries, on a
  catalogue of 50 000 products.
- **SC-003**: A dry run and an apply of a 50 000-row SEO sheet each complete within 60 seconds.
  *Measured 2026-12-23* (`backend/test/perf/seo/seo-meta-sheet.bench.ts`, development machine, 7.9 MiB
  file with titles, descriptions and spec 220's two columns): check 2.2 s; apply 10.4 s creating every
  override and 16.1 s updating every one; undo 10.1 s. It also completes with the heap limited to 1 GB.
  With a storefront running, the answer also waits for its revalidation: 50 calls, about 0.4 s.
- **SC-004**: Through a profile without the opt-in, 0 SEO values change, whatever the file holds.
- **SC-005**: Undoing an SEO sheet import restores 100 % of the overrides not changed since, and
  reports every one that was.
- **SC-006**: With `seo` switched off, no SEO column, entity or control is offered anywhere, and no
  stored SEO value, profile choice or import record is lost when it is switched back on.

## Assumptions

- Spec 214's Global URL key is a category's `slug`; the sheet's category `key` is that value. Until
  214's uniqueness is on the instance, a key held by several live categories is refused as
  ambiguous rather than guessed.
- A CMS page is keyed by its slug, as spec 213 keys a CMS page target
  (`specs/213-url-redirects/contracts/csv-format.md`, column `target`); a slug that more than one
  page holds (nested pages) is refused as ambiguous, and the export's `id` avoids it.
- The products file's limits (50 000 rows, 500 columns, 10 MiB) are unchanged; SEO columns count
  towards the 500.
- No new permission code: the products file stays on `catalog:read` / `catalog:write`; the SEO sheet
  follows the SEO screen's editor (`catalog:write`).
- No new setting: the limits and the undo depth are constants, not operator configuration.

## Out of scope

- URL keys (spec 214) and redirects (spec 213).
- Fixing the meta-tag resolver's language walk for category and CMS page overrides (#2687) and
  rendering them on the storefront (#2688): bugs, fixed in their own standalone PRs **before** 216
  ships; 216's category/CMS sheet is release-gated on both (ruling OQ-1 as amended).
- Per-page robots and canonical: feature issue #2689 (ruling OQ-3). *(2026-12-23, requirements from
  spec 220)*: their columns are spec 220's PR-6; 216 provides the column definitions, the per-cell
  check, the batched lookup and the whole-override rules they plug into (FR-060 – FR-067).
- CMS pages' own meta title and description fields, which `cms` stores on the page.
- Blog posts and blog categories: `seo` stores no overrides for them; they can join the sheet
  additively as entity types later.
- An undo for products file imports (ruling OQ-5).

## Rulings

**Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override.** They replace
the questions OQ-1 – OQ-6 of the first draft (PR #2685); `research.md` keeps the reasoning and the
rejected alternatives.

- **OQ-1 — Category and CMS page overrides are stored but never applied: two bugs, fixed first.**
  Reading the code for this design found that the meta-tag resolver's walk for a category or CMS
  page looks only for a row with neither channel nor language, which these pages never have
  (`packages/modules/seo/src/backend/services/meta-tag-resolver.service.ts`, `scopeChain`), and that
  the storefront never asks `seo` about them (`storefront/app/(catalog)/c/[slug]/page.tsx` uses the
  category name, `storefront/app/(content)/[...slug]/page.tsx` the page's own meta fields). This is
  true of **admin-entered overrides today** as well: they are saved and silently ignored. Filed as
  bugs **#2687** (resolver) and **#2688** (storefront rendering). Bugs come before features: both are
  fixed as small standalone PRs **before** 216's implementation ships, and 216 is release-gated on
  them (plan.md § *Release gate*, task T051). The documentation limitation (FR-053) applies only if
  they slip.
- **Amendment to OQ-1, dated 2026-12-17, made on the owner's behalf; owner informed.** The gate is
  narrowed to the category and CMS page sheet (PR-3 and its admin UI, PR-4b). The products file half
  (PR-1, PR-2, and its admin UI, PR-4a — split out after review of PR #2685) —
  product SEO renders on the storefront today — may merge and ship on its own. One guard stays: a
  release that carries PR-1/PR-2 but not the fixes of #2687 and #2688 MUST NOT promise category or
  CMS page SEO import in its release notes or changesets; PR-1/PR-2 changesets and docs fragments
  are worded as products-only, and their verification tasks check it.
- **OQ-2 — A profile without the opt-in and a file with SEO columns: as recommended.** The columns
  are ignored with one warning that names them and the profile setting *Allow SEO metadata columns*
  that would allow them; nothing of them is written. Refusing the whole file was rejected because
  every re-import of an export through an existing profile would fail.
- **OQ-3 — Robots and canonical per page: out of scope.** `seo` stores neither per page; it is
  feature issue **#2689**. The sheet can gain the columns additively then. *(2026-12-23, requirements
  from spec 220)*: spec 220 now stores both on the override row; the ruling stands for 216's own
  columns, and "additively" is made concrete by FR-060 – FR-067.
- **OQ-4 — Open Graph image paths on products: widen.** The product editor's save schema moves from
  `httpUrlSchema` to the shared `ogImageUrlSchema` (`http(s)` without credentials, or a single-`/`
  path), so the editor, the products file and the sheet accept one rule.
- **OQ-5 — Undo: whole-import undo for the SEO sheet, the 20 most recent imports; none for the
  products file.**
- **OQ-6 — Permission: `catalog:write` for both export and import of the sheet; no new permission
  code.**

**Question raised by the amendment of 2026-12-23 (requirements from spec 220)** — **ruled B by the
coordinator on 2026-12-23**, and landed in PR-1 step A: `catalog` adds `seo:<field>` beside `seo` to
`changedFields` for the products import and the editor's save alike; `search`'s skip reads "every
changed field is `seo` or `seo:<field>`". Every existing reader of `changedFields` was checked for an
exact-list comparison before the change (none compares the whole list; the readers use `includes` /
`some`, or copy it).

- **OQ-7 — Which product imports announce a directive change? (ruled B, 2026-12-23)** The products
  file writes through `catalog`'s per-product Command, whose `product.updated.v1` names only `seo`
  among its changed fields. Spec 220 (`packages/modules/seo/src/backend/services/directive-target-changes.ts`
  on `integration/220-page-robots-canonical`) reads **every** product event naming `seo` as a
  directive change, so once spec 220 is on `master` a products file that changes only titles
  announces `SEO_PAGE_DIRECTIVES_CHANGED_EVENT` for each product and marks its sitemap parts — 30 000
  marks for SC-001's migration, none of them needed. Options:
  - **A** — keep it: correct, and the sitemap absorbs the marks within spec 217's bound; cost: wasted
    sitemap work on every SEO-only products import and every editor save of a title.
  - **B (recommended)** — the product Command also names each SEO field it changed as
    `seo:<field>` in `changedFields` (beside `seo`, which stays for every existing reader); spec 220's
    handler announces only for `seo:robots` / `seo:canonical`, and `search`'s skip (FR-047) reads "every
    changed field is `seo` or `seo:<field>`". Compatible (`changedFields` is a list of strings); 216
    lands the `catalog` side for the import and the save alike; 220 narrows its handler.
  - **C** — `catalog` emits a separate product directive event: a second event for one write, and a
    contract of its own; rejected as heavier than B for the same information.

**Coordinator ruling of 2026-12-23 (not an owner ruling) — new export content is asked for, option A.**
A caller that asks for nothing new gets exactly the bytes it gets today. So the products export's
default is `?columns=catalog`: with `seo` on or off it is byte for byte the export before 216 — no
byte order mark, no SEO column. `?columns=all` and `?columns=seo` add the SEO columns **and** the byte
order mark. The rule protects existing API callers; the SEO sheet has none, so FR-045's byte order
mark stays as written for it. The categories export exists on `master` (feature 214's URL-key
columns) and 216 does not change it: its default export stays as it is, with no byte order mark.
PR-4a lets the operator choose the columns in the admin export (T086, T087), so nobody has to know
the parameter; until then the module documentation (English and Polish) names it. Amended with it:
US2 scenario 1, FR-015, FR-018, FR-045 and `contracts/products-csv-seo.md` §6.

**Coordinator rulings of 2026-12-23 (not owner rulings) — the not-UTF-8 refusal, on review of
#2987.** The refusal stays, for every entity's import, and it is a change of behaviour for API callers
as well as the admin, so the upgrade note says so outside the SEO section.

- **It tells the operator what to do.** The detail carries `code: 'not_utf8'` and `row`; the English
  message names "CSV UTF-8", and the admin import screens word the code themselves (English and
  Polish): save the file in Excel as "CSV UTF-8" and upload it again.
- **Only bytes that fail a strict UTF-8 decode are refused; U+FFFD is not.** U+FFFD is a valid
  character, and earlier Windows-1250 imports left it in stored data, so an export re-imported
  unchanged must not be refused. The U+FFFD scan existed only because the admin read the file with
  `file.text()`; the admin screens now send the file as its bytes (`Content-Type: text/csv`, through
  the admin kit's client, which sends a `Blob` as it is). A body sent as a JSON string is read as text,
  as before; a JSON body that is not a string is `400 VALIDATION_FAILED`, not a `500`.
- **`row` is the CSV row, not the file's line.** It is counted by the CSV quoting rule (the header is
  row 1; a line break inside a quoted cell does not start a row), so it is the row a spreadsheet shows.

Amended with them: FR-045, `contracts/admin-api.md`, `contracts/seo-meta-sheet.md` §1 and
`data-model.md`.

**Coordinator ruling of 2026-12-23 (not an owner ruling) — the language of a conflict link, option
A.** A conflict listed after an undo links to the SEO editor with the conflict's language
(`/seo?entityType=…&entityId=…&language=…`), and the editor opens in that language. A missing,
empty or malformed language falls back to the editor's default, as a link without one does. A
well-formed language the shop no longer offers is **not** refused: the conflict's language comes
from an override that exists, and opening the editor in it is what the operator needs to resolve
the conflict. The editor loads no list of offered languages for this. Every click on a conflict link
re-applies it — language, scroll and heading focus — including the same link twice and the same
page in another language. Amended with it: FR-031 (the conflict links).

