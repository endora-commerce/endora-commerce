# Contract: ports, port options and manifest edges

All additions are compatible under `specs/conventions/contract-surface.md`: new ports, new methods
on an existing port interface, new optional members of existing **option** types. No return type
that a published port already answers is widened — in particular `BulkImportReport` (the return of
`catalogBulkImportPort.importProducts`) is untouched; the new warning kinds are `import_export`'s
own (§5).

**What ships when** (review of PR #2685, G2): the products PRs (PR-1, PR-2) publish only what the
products file uses. Everything that exists only for the category/CMS sheet — `exportSheetRows`
(§1), `seoMetaOverrideCommandPort` (§2), the sheet-only members of the centre report (§5), the
sheet constants (§8) and `listBySlugs` (§6) — ships in PR-3, behind the release gate. Adding a
method or an optional member then is additive.

*(2026-12-23, requirements from spec 220)* — PR-1 **step A** (the seams, pushable alone) publishes
`SeoFileColumn`, `SEO_PRODUCT_FILE_COLUMNS`, `SeoColumnFamily`, the widened `ProductImportCell.field`,
`SeoProductCellCheck`, `SeoCellCheckAnswer` and `SeoProductMetaWritePort.checkCells` (§3, §4, §11).
PR-1 step B adds the rest of PR-1; PR-2 adds `globalColumns?`, `seoScopedColumns?` and
`SeoProductOverrideRow`; PR-3 adds `SEO_META_SHEET_VALUE_COLUMNS`, `SEO_META_SHEET_COLUMNS` and the
sheet's record types.

## 1. `seoMetaOverrideReadPort` (new, owner `seo`) — `packages/contracts/src/seo.ts`

```ts
/**
 * Container name: `seoMetaOverrideReadPort`. Owner: `seo` (spec 216, research R-5, R-9).
 * The read port of the SEO metadata override aggregate. Reads only; no permission checked —
 * the caller is the gate.
 *
 * **Owner off:** resolving this port throws `ModuleDisabledError` (503).
 */
export interface SeoMetaOverrideReadPort {
  /**
   * Every product override row, own values only, ordered by (productId, channelId, languageCode),
   * paged by an opaque cursor. For `catalog`'s products export (R-5): orphan filtering is the
   * caller's, which owns the membership rule.
   */
  listProductOverrides(cursor: string | null, limit: number): Promise<{ rows: SeoProductOverrideRow[]; next: string | null }>;
  /**
   * Added in PR-3 (the sheet), not in PR-2.
   * The SEO sheet's export rows (`contracts/seo-meta-sheet.md` §8): overrides of non-deleted
   * categories (active or not) and existing CMS pages, with `key` resolved (category Global key,
   * CMS slug), ordered by entity type, key, language.
   */
  exportSheetRows(cursor: string | null, limit: number): Promise<{ rows: SeoMetaExportRow[]; next: string | null }>;
}
```

*(2026-12-23, requirements from spec 220)* — both methods list **every** stored override row of the
pages they cover, a row holding none of 216's columns included, and answer its values keyed by the
projection key of `seoMetaOverrideAuditState`, as stored (`data-model.md` §6):

```ts
export interface SeoProductOverrideRow {
  productId: string;
  channelId: string | null;
  languageCode: string | null;
  /** Every value the row holds; inherited keys absent; a key the caller has no column for is skipped. */
  values: Readonly<Record<string, SeoProductMetaOwnValue>>;
}
export interface SeoMetaExportRow {
  entityType: 'category' | 'cms_page';
  id: string;
  key: string;
  language: string;
  /** Every value key of the row as stored (a canonical override as its cell); `null` = inherits. */
  values: Readonly<Record<string, string | null>>;
}
```

## 2. `seoMetaOverrideCommandPort` (new, owner `seo`) — `packages/contracts/src/seo.ts`

```ts
/**
 * Container name: `seoMetaOverrideCommandPort`. Owner: `seo` (spec 216, research R-9).
 * The aggregate write port of SEO metadata overrides (`module-composition.md` item 2a):
 * one audited Command per method with the ambient actor; no permission checked (the import/export
 * centre's route gate is `catalog:write`); called after the caller's own commit.
 *
 * **Owner off:** resolving this port throws `ModuleDisabledError` (503); the centre withdraws
 * the `seo-meta` entity first, so the call is not reached.
 */
export interface SeoMetaOverrideCommandPort {
  /**
   * Validates the rows against stored data (keys, ids within type, languages, values) and, unless
   * `dryRun`, runs one `seo_meta_override.import` Command over the accepted rows. Refusals are in
   * the report, never thrown; more than `SEO_META_SHEET_ROWS_MAX` rows is `400 VALIDATION_FAILED`
   * (the adapter checks it first; this is the defence). `dryRun` is a read and runs no Command.
   * Nothing changed ⇒ no Command, `importId: null`. Row positions in the report are 0-based
   * `index` / `firstIndexes`; the caller maps them to its own numbering.
   */
  importOverrides(
    rows: readonly SeoMetaSheetRow[],
    options: AggregateCommandOptions & { dryRun: boolean; fileName?: string },
  ): Promise<SeoMetaImportReport>;
}

/** The port's answer (Zod: `seoMetaImportReportSchema`). */
export interface SeoMetaImportReport {
  dryRun: boolean;
  outcomes: { created: number; updated: number; removed: number; unchanged: number; refused: number };
  /** The applied import's id; `null` on a dry run or when nothing changed. Always present. */
  importId: string | null;
  errors: Array<{ index: number; code: string }>;
  fieldErrors: Array<{ index: number; column: string; code: string }>;
  warnings: Array<
    | { kind: 'seo_display_length'; column: string; limit: number; rows: number; firstIndexes: number[] }
    | { kind: 'language_not_offered'; language: string; rows: number }
    | { kind: 'key_differs'; index: number }
  >;
  /** The whole counts, when a list was cut at 1 000. */
  truncated?: { errors: number; fieldErrors: number };
}
```

The undo is `seo`'s admin route (`contracts/admin-api.md`), not a port method: nobody but `seo`'s
own screen asks for it (YAGNI; the port gains it additively if a caller appears).

## 3. `SeoProductMetaWritePort` — one method added *(2026-12-23, requirements from spec 220; was "unchanged")*

Its validation already accepts `ogImageUrlSchema` paths. `catalog` calls it from the import Command
as it does from the save (`readWithin` / `applyWithin`, `addSeoAudit`). It gains `checkCells` (an
additive method on the interface the container binds), the async per-cell step of the products file
(§11.3). Ships in PR-1 step A.

## 4. `CatalogBulkImportPort` (owner `catalog`) — additive option, unchanged return

```ts
importProducts(
  rows: readonly ProductImportRow[],
  options?: {
    dryRun?: boolean;
    /**
     * Spec 216 (FR-010 – FR-013) — the run's profile allows SEO columns. Without it every
     * `seo:<field>` cell is refused `not_supported`, as on the connector path.
     */
    writeSeo?: boolean;
  },
): Promise<BulkImportReport>; // unchanged
exportScopedValues(options?: { columns?: 'all' | 'catalog' | 'seo' }): Promise<ScopedValuesExport>;
```

*(2026-12-23, requirements from spec 220)* — the record types around it:

```ts
/** A products-file SEO column family: `seo:<field>` for any row of `SEO_PRODUCT_FILE_COLUMNS`. Open, not a closed set. */
export type SeoColumnFamily = `seo:${string}`;

/** Parameter type only (write direction): widening `field` is compatible. */
export interface ProductImportCell extends Omit<ProductScopedWriteCell, 'field'> {
  field: FieldPath | SeoColumnFamily;
  column?: string;
}

export interface ScopedValuesExport {
  columns: Array<{ field: FieldPath; channelId: string; channelCode: string; languageCode: string | null }>; // unchanged; never an SEO column
  values: Record<string, Record<string, ScopedExportValue>>;                                                // unchanged; SEO cells too
  /** Spec 216 — Global SEO columns, in table position order. */
  globalColumns?: Array<{ field: SeoColumnFamily }>;
  /** Spec 216 — every Channel and Channel × language SEO column (216's five and later ones). */
  seoScopedColumns?: Array<{ field: SeoColumnFamily; channelId: string; channelCode: string; languageCode: string | null }>;
}
```

`FieldPath` is **not** widened: it is read in the answers of `exportScopedValues` and
`catalogProductCommandPort.applyScopedValues`, so a new member would widen a published return
(`check:release-intent`). SEO columns therefore never enter `columns`; `seoScopedColumns` is the
member of their own, and both new members are typed over the open `SeoColumnFamily`.

`exportScopedValues` gains the optional `columns` argument (an option, so additive); its return
`ScopedValuesExport` is a type `catalog` produces and `import_export` consumes — the new optional
member `globalColumns?` widens what the caller receives, which the direction allows. Doc block of
`importProducts` gains one sentence: *"`seo:<field>` cells are written only with `writeSeo`, through
`seo`'s write port inside the row's Command; with `seo` absent they are refused `not_supported` and
the rest applies."*

## 5. The centre's import report (owner `import_export`) — `packages/contracts/src/import-export.ts`

New response schema `importExportImportReportSchema` (PR-1 ships today's fields plus
`seo_columns_ignored` and `seo_display_length`; PR-3 adds the sheet-only members `outcomes?`,
`importId?`, `language_not_offered`, `key_differs` — additive optional members), describing what
`POST /api/v1/admin/import/:entity` answers for every entity — today's `ImportReport`
(`import-export-service.ts`), now written down as a Zod schema, plus:

- `outcomes?` and `importId?` (sheet only; passed through from the port);
- `warnings?`, a union of `unmapped_locale` (existing), `seo_columns_ignored { columns, cells,
  profileSetting: 'allowSeoColumns' }`, `seo_display_length { column, limit, rows, firstRows }`,
  `language_not_offered { language, rows }` and `key_differs { rowNumber }`.

`ImportReport.warnings` stops being typed as `BulkImportReport['warnings']` and becomes the
schema's inferred type. `AdapterImportReport` becomes
`Omit<BulkImportReport, 'warnings'> & { warnings?, outcomes?, importId?, truncated? }`, so an
adapter may add warnings that no owner port answers. The service's mapping
(`import-export-service.ts`) carries `outcomes`, `importId` and `warnings` across and converts every
0-based position (errors, field errors, `key_differs.index`, `firstIndexes`) to `rowNumber`
(`index + 2`). The admin renders unknown warning kinds generically, so an older admin is not broken.

## 6. `CmsPageReadPort` (owner `cms`) — one method added

```ts
/**
 * Spec 216 — every existing page whose own slug is one of these (exact match after NFC; a slug
 * may be held by more than one page in different parents, hence a list). Per-language slug
 * translations (`CmsPageRecord.translations`) are not matched: the sheet's export writes the own
 * slug, and one key must name one address. For the SEO metadata
 * sheet's `key` lookup; the deprecated `findByPath` is not used.
 */
listBySlugs(slugs: readonly string[]): Promise<CmsPageRecord[]>;
```

Additive on the interface (new method, implemented by the owner). A `@endora-commerce/mod-cms`
changeset (`minor`) ships with it.

## 7. The change announcement

The sheet's import and revert Commands announce changed (`entityType`, `entityId`) pairs through
the signal bug #2688 gives `seo_meta_override.upsert` / `.delete` (`contracts/seo-meta-sheet.md` §7).
If #2688 ships a domain event, the sheet emits the same event per pair through the outbox; if it
ships a cache-tag invalidation, the Command calls it once per batch of ≤ 1 000 pairs after commit.
Either way it is the editor's signal, not a new one. The products file needs nothing: its row
Command already emits `product.updated.v1`, which the storefront's product cache follows.

*(2026-12-23, requirements from spec 220)* — **one place, after the write**. On 216's base #2688 has
shipped the event `SEO_META_CHANGED_EVENT` (with `SEO_META_CHANGED_MAX_TARGETS` and its chunk helper in
`packages/contracts/src/seo.ts`). The Commands do not emit it themselves; they hand the rows they
changed to the announcers composed into them (`seo`-internal, in
`packages/modules/seo/src/backend/commands/seo-meta-import.commands.ts`):

```ts
/** One override an import or its undo changed. States are `seoMetaOverrideAuditState`; `null` = no row. */
export interface SeoMetaRowChange {
  readonly overrideId: string;
  readonly address: SeoMetaOverrideAddress;
  readonly before: SeoMetaOverrideState | null;
  readonly after: SeoMetaOverrideState | null;
  /** `changedSeoMetaKeys(before, after)` — never empty for a listed change. */
  readonly changedKeys: readonly string[];
}

/**
 * Called once per Command, inside `run`, after every write, with every row the Command changed
 * (import: created, updated, removed; revert: restored). Emits on the event bus, which buffers in the
 * Command's scope and dispatches on commit only — a rolled-back Command announces nothing. Never
 * called on a dry run or when nothing changed.
 */
export type SeoMetaRowChangeAnnouncer = (changes: readonly SeoMetaRowChange[], em: EntityManager) => Promise<void>;

export function makeImportSeoMetaOverridesCommand(input: { …; announcers: readonly SeoMetaRowChangeAnnouncer[] }): Command<…>;
export function makeRevertSeoMetaImportCommand(input: { …; announcers: readonly SeoMetaRowChangeAnnouncer[] }): Command<…>;
```

| Announcer | Composed by | Rows | Event |
| --- | --- | --- | --- |
| pages changed | 216 (PR-3), `seo`'s `index.ts` | every change, distinct (`entityType`, `entityId`) | `SEO_META_CHANGED_EVENT`, ≤ `SEO_META_CHANGED_MAX_TARGETS` targets per event |
| directives changed | spec 220 PR-6, `seo`'s `index.ts` | changes whose `changedKeys` include `robots` or `canonical`, plus the pages naming them (one reverse-lookup query per page type per batch) | `SEO_PAGE_DIRECTIVES_CHANGED_EVENT`, ≤ `SEO_PAGE_DIRECTIVES_CHANGED_MAX_TARGETS` per event (220's `directiveAnnouncements`) |

Products (OQ-7, ruled B on 2026-12-23): the row Command's `product.updated.v1` names `seo` and, beside
it, `seo:<field>` for each SEO field it changed — the products import and the editor's save alike
(PR-1 step A). Spec 220's directive handler narrows to `seo:robots` / `seo:canonical`; `search` skips an
event whose every changed field is `seo` or `seo:<field>`.

## 8. Constants (`packages/contracts/src/seo.ts`)

PR-1: `SEO_TITLE_DISPLAY_LENGTH = 60`, `SEO_DESCRIPTION_DISPLAY_LENGTH = 160` (the resolver's
`TITLE_MAX` / `DESCRIPTION_MAX` import them). PR-3: `SEO_META_SHEET_ROWS_MAX = 50_000`,
`SEO_META_IMPORT_UNDO_DEPTH = 20`, `SEO_META_SHEET_COLUMNS` (the header of the sheet's §2) —
*(2026-12-23)* derived from `SEO_META_SHEET_VALUE_COLUMNS` and typed `readonly string[]` (§11.1). The
display lengths are also each table row's `displayLength`, which reads the two constants.

## 9. Manifest edges

| Module | Edge | Kind | `whenAbsent` |
| --- | --- | --- | --- |
| `import_export` | `seoMetaOverrideReadPort` | `degrades-without` | "The import/export centre stops offering the SEO metadata entity; every other entity is unaffected." |
| `import_export` | `seoMetaOverrideCommandPort` | `degrades-without` | "The import/export centre stops offering the SEO metadata import, and refuses a products file with SEO columns when its profile allows them; every other entity is unaffected." |
| `catalog` | `seoMetaOverrideReadPort` | `degrades-without` | "The products export carries no SEO columns." |
| `catalog` | `seoProductMetaWritePort` (existing, `refuses-without`) | — | sentence rewritten to name the import (the manifest caps `whenAbsent` at 200 characters): "while SEO is off, a product save changing SEO fields is refused and a products import refuses its SEO cells, the rest applying; other saves and duplicates are unaffected" (PR-1 step A) |
| `seo` *(2026-12-23, PR-3)* | `adminUserReadPort` | `degrades-without` (`admin_users`) | "The list of SEO metadata imports shows no administrator name." |

The products file's SEO columns reach the centre through `catalog`'s export, not through
`seoMetaOverrideReadPort`, which is why the first row names only the sheet. `seo`'s own
`dependencies` are unchanged (`auth`, `catalog`, `cms`); the import service reads categories through
`catalogCategoryReadPort.listAll`, CMS pages through `CmsPageReadPort.findByIds` / `listBySlugs`, and
sales channels through the kernel's `salesChannelResolutionPort`.

## 10. Error codes

- `seo` manifest `errorCodes` gains `SEO_META_IMPORT_NOT_REVERTIBLE` (`409`, details `{ importId }`),
  with sentences in `packages/modules/seo/i18n/{en,pl}.json`.
- `import_export` manifest `errorCodes` gains `IMPORT_EXPORT_TOO_MANY_COLUMNS` (`422`, details
  `{ columns, limit }`), with sentences in `packages/modules/import_export/i18n/{en,pl}.json`.
- Too many rows (sheet) and a body that is not UTF-8 (every entity) are `400 VALIDATION_FAILED` —
  one status, the same the products file already uses for its row cap.
- Row and cell refusal codes of the sheet (`missing_identity`, `not_found`, `ambiguous_key`, `ambiguous_language`,
  `invalid_entity_type`, `product_in_products_file`, `invalid_language`, `DUPLICATE_IN_FILE`,
  `too_long`, `unsafe_url`, `not_emptyable`; *2026-12-23*: and whatever code a column's check
  answers — spec 220's included — which the products file now reports too) are report codes, translated by the admin's import
  report from `packages/modules/import_export/i18n/{en,pl}.json`, like the products file's cell
  codes.

## 11. Column tables and the per-cell check *(2026-12-23, requirements from spec 220)*

### 11.1 The tables (`packages/contracts/src/seo.ts`, data only)

```ts
/** One SEO value column of a file. Data only: its reader and check are `seo`'s binding of the same `field`. */
export interface SeoFileColumn {
  /** The value's key in `seoMetaOverrideAuditState` and in every `values` map of the read port. */
  readonly field: string;
  /** As the file spells it: the sheet's header (`title`), or the products file's family (`seo:title`). */
  readonly column: string;
  /** 1-based order among the file's SEO value columns; exports write them in this order. */
  readonly position: number;
  /** `NULL` in the file: the deliberately empty value, or refused `not_emptyable`. */
  readonly nullCell: 'empty_value' | 'not_emptyable';
  /** Above this many characters the report warns (`seo_display_length`); never a refusal. */
  readonly displayLength?: number;
}

/** PR-1. The products file's SEO columns; scope suffixes and source-locale forms come from the grammar. */
export const SEO_PRODUCT_FILE_COLUMNS: readonly SeoFileColumn[];
/** PR-3. The sheet's value columns, after the identity columns `entity_type`, `id`, `key`, `language`. */
export const SEO_META_SHEET_VALUE_COLUMNS: readonly SeoFileColumn[];
/** PR-3. The sheet's header: the identity columns, then the value columns by position. */
export const SEO_META_SHEET_COLUMNS: readonly string[];
```

Typed `readonly SeoFileColumn[]`, never `as const`: a row spec 220 adds changes a value, not a type,
so `check:release-intent` sees no contract change. Every consumer reads the table — the products
grammar, the text and formula guard, the cell counts, the warnings, the opt-in drop, the off-state
refusal, `catalog`'s SEO branch and `writeSeo`, the export's column order, the sheet's header, adapter
and service — and none names a field. The rows are in `contracts/products-csv-seo.md` §1a and
`contracts/seo-meta-sheet.md` §2a. A unit test holds each products row's `nullCell` equal to the
`emptyable` of its family in `PRODUCT_FIELD_SCOPE_SETS`, and each row of both tables to a binding in
`seo`.

### 11.2 The per-cell check (`seo`-internal, `packages/modules/seo/src/backend/services/seo-file-columns.ts`)

```ts
export interface SeoPageRef { readonly entityType: SeoEntityType; readonly entityId: string }

/** One cell to check: the row's page, the row's scope, the cell's op. */
export interface SeoCellCheckInput {
  readonly field: string;
  readonly page: SeoPageRef;
  readonly scope:
    | { readonly kind: 'product'; readonly ref: ScopeRef }
    | { readonly kind: 'language'; readonly language: string };
  readonly op: ScopedWriteOp<string>;
}

export type SeoCellCheckOutcome =
  | { readonly ok: true; readonly op: ScopedWriteOp<string> } // normalised: what is written and compared
  | { readonly ok: false; readonly code: string };            // the reason, reported as text

/** What a batch looked up. Asking about a page no cell of the batch declared in `needs` throws (a bug). */
export interface SeoBatchFacts {
  pageExists(page: SeoPageRef): boolean;
}

/** One column's check. 216 supplies the five; spec 220's PR-6 supplies `robots` and `canonical`. */
export interface SeoColumnCheck {
  /** Pure. Pages whose existence this cell's check needs. Absent = none (216's five). */
  readonly needs?: (cell: SeoCellCheckInput) => readonly SeoPageRef[];
  /** Pure over the batch's facts; one cell; never throws for a bad value. */
  readonly check: (cell: SeoCellCheckInput, facts: SeoBatchFacts) => SeoCellCheckOutcome;
}

export interface SeoColumnBinding {
  readonly field: string;
  readonly check: SeoColumnCheck;
  /** The reader: the stored value a file writes. Default `state[field]` — as stored, never resolved. */
  readonly read: (state: SeoMetaOverrideState) => string | null;
}

/** One stored-data lookup: which of `ids` exist. Called at most once per page type per batch. */
export type SeoPageExistenceLookup = (entityType: SeoEntityType, ids: readonly string[]) => Promise<ReadonlySet<string>>;

/**
 * Runs a batch: collects every cell's `needs`, calls `lookup` once per page type that any cell
 * needs (none when no cell needs any), then one `check` per cell. Answers in input order. A field
 * with no binding answers `not_supported`.
 */
export function checkSeoCells(
  bindings: ReadonlyMap<string, SeoColumnBinding>,
  cells: readonly SeoCellCheckInput[],
  lookup: SeoPageExistenceLookup,
): Promise<SeoCellCheckOutcome[]>;
```

`SEO_COLUMN_BINDINGS` (216: the five; PR-6 adds two) and the lookup — composed in `seo`'s `index.ts`
over `catalogProductReadPort.findByIds`, `catalogCategoryReadPort.findByIds` and
`cmsPageReadPort.findByIds` — are injected wherever the runner runs, so tests pass a reduced table or
a test-only binding with `needs`. 216's five checks are those of `validateMeta` in
`product-meta-write.ts` (lengths ⇒ `too_long`, image URL ⇒ `unsafe_url`, `inherit` at a product's
Global ⇒ `inherit_at_global`; `empty` accepted for a product, never reaching the sheet's port).

### 11.3 The products file's async step — `SeoProductMetaWritePort.checkCells` (contracts, PR-1 step A)

```ts
export interface SeoProductCellCheck {
  readonly productId: string;
  readonly scope: ScopeRef;
  /** A `field` of `SEO_PRODUCT_FILE_COLUMNS` (`title`, …; spec 220 adds `robots`, `canonical`). */
  readonly field: string;
  readonly op: ScopedWriteOp<string>;
}

export type SeoCellCheckAnswer =
  | { readonly ok: true; readonly op: ScopedWriteOp<string> }
  | { readonly ok: false; readonly code: string };

export interface SeoProductMetaWritePort<EM = unknown> {
  readWithin(…): …;   // signature unchanged; throws on a field outside the five (review of #2959)
  applyWithin(…): …;  // signature unchanged; throws on a field outside the five, refuses an unknown op `invalid`
  /**
   * Spec 216 — checks product SEO cells before any write, each on its own: one refusal never refuses
   * another cell. Reads only, writes nothing, on no transaction of the caller's. Stored data a check
   * needs is looked up once per page type per call, at most 1 000 ids per read; a page whose owner
   * module is off does not exist for a check. Answers in input order; a field it does not know
   * is `not_supported`. If it throws, the caller's whole call fails before anything is written.
   */
  checkCells(input: { cells: readonly SeoProductCellCheck[] }): Promise<SeoCellCheckAnswer[]>;
}
```

`catalog`'s `importProducts` calls it **once per call**, for every SEO cell of the call's rows, before
any row's dry-run plan or Command; `planImport` / `planIntegrationCells` stay pure and receive the
answers. A refused cell becomes `BulkImportReport.fieldErrors[] = { index, column, code }` with the
check's code as text and is left out of the row; an accepted cell carries the normalised op. The
products adapter hands rows to `importProducts` in calls of at most 1 000 rows. The SEO refusals
travel in `catalog`'s internal import result, never in `ProductScopedWriteResult.refused`, whose
`code` is the closed `ProductScopedWriteRefusalCode`. `applyWithin` keeps its own checks as the
defence (FR-061).

**If `checkCells` throws** — a read failing, a bug in a binding — `importProducts` fails as a whole
before anything is written: it calls `checkCells` once, before any row's plan or Command, so no row of
that call is imported, on the dry run as on the import. A refused cell is an answer, never a throw.
*(Review of #2959, 2026-12-23.)* The page-existence lookup behind it answers "none exists" for a page
whose owner module (`catalog`, `cms`) is off — its port would answer 503 and fail the call — and every
read, in the lookup and in `checkSeoCells`, names at most 1 000 ids (`SEO_PAGE_LOOKUP_CHUNK`).

### 11.4 What spec 220's PR-6 adds — and nothing else

| Where | Addition |
| --- | --- |
| `SEO_PRODUCT_FILE_COLUMNS` | rows `seo:robots` (6), `seo:canonical` (7), `nullCell: 'not_emptyable'` |
| `SEO_META_SHEET_VALUE_COLUMNS` | rows `robots` (10), `canonical` (11), `nullCell: 'not_emptyable'` |
| `SEO_COLUMN_BINDINGS` | the two checks (canonical's `needs` = its identity target) and readers (default) |
| `seo`'s composition | the directive announcer of §7; a batched existence lookup if 220's definition of "exists" differs from `findByIds` |
| `SeoProductMetaWritePort.readWithin` / `applyWithin` (`seo`'s `product-meta-write.ts`) | `robots` and `canonical` in the fields the port stores, with `SEO_PRODUCT_ROW_VALUE_PROPERTIES`. **Required, not optional**: both throw on a field outside the five (review of #2959), so a binding added without widening them fails the import call loudly instead of being reported and audited as written with nothing stored |
| `applySeoMetaOverrideState` | the `robots` and `canonical` keys — required by T118's guard in whichever merge comes second |
