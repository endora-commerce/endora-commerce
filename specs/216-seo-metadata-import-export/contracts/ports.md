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

## 2. `seoMetaOverrideCommandPort` (new, owner `seo`) — `packages/contracts/src/seo.ts`

```ts
/**
 * Container name: `seoMetaOverrideCommandPort`. Owner: `seo` (spec 216, research R-9).
 * The aggregate write port of SEO metadata overrides (`module-composition.md` item 2a):
 * one audited Command per method with the ambient actor; no permission checked (the import/export
 * centre's route gate is `catalog:write`); called after the caller's own commit.
 *
 * **Owner off:** resolving this port throws `ModuleDisabledError` (503); the centre withdraws
 * the `seo_meta` entity first, so the call is not reached.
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
}
```

The undo is `seo`'s admin route (`contracts/admin-api.md`), not a port method: nobody but `seo`'s
own screen asks for it (YAGNI; the port gains it additively if a caller appears).

## 3. `SeoProductMetaWritePort` — unchanged

Its validation already accepts `ogImageUrlSchema` paths. `catalog` calls it from the import Command
as it does from the save (`readWithin` / `applyWithin`, `addSeoAudit`).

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

## 8. Constants (`packages/contracts/src/seo.ts`)

PR-1: `SEO_TITLE_DISPLAY_LENGTH = 60`, `SEO_DESCRIPTION_DISPLAY_LENGTH = 160` (the resolver's
`TITLE_MAX` / `DESCRIPTION_MAX` import them). PR-3: `SEO_META_SHEET_ROWS_MAX = 50_000`,
`SEO_META_IMPORT_UNDO_DEPTH = 20`, `SEO_META_SHEET_COLUMNS` (the header of the sheet's §2).

## 9. Manifest edges

| Module | Edge | Kind | `whenAbsent` |
| --- | --- | --- | --- |
| `import_export` | `seoMetaOverrideReadPort` | `degrades-without` | "The import/export centre stops offering the SEO metadata entity; every other entity is unaffected." |
| `import_export` | `seoMetaOverrideCommandPort` | `degrades-without` | "The import/export centre stops offering the SEO metadata import, and refuses a products file with SEO columns when its profile allows them; every other entity is unaffected." |
| `catalog` | `seoMetaOverrideReadPort` | `degrades-without` | "The products export carries no SEO columns." |
| `catalog` | `seoProductMetaWritePort` (existing, `refuses-without`) | — | sentence extended: "…; a products import's SEO cells are refused per cell while SEO is off, its other cells apply." |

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
- Row and cell refusal codes of the sheet (`not_found`, `ambiguous_key`, `ambiguous_language`,
  `invalid_entity_type`, `product_in_products_file`, `invalid_language`, `DUPLICATE_IN_FILE`,
  `too_long`, `unsafe_url`, `not_emptyable`) are report codes, translated by the admin's import
  report from `packages/modules/import_export/i18n/{en,pl}.json`, like the products file's cell
  codes.
