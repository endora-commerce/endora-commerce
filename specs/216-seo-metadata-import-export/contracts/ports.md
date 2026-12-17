# Contract: ports, port options and manifest edges

All additions are compatible under `specs/conventions/contract-surface.md`: new ports, new
optional members of existing option and return types, no method removed or narrowed.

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
   * The SEO sheet's export rows (`contracts/seo-meta-sheet.md` §7): overrides of live, active
   * categories and existing CMS pages, with `key` resolved, ordered by entity type, key, language.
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
 * the `seo-meta` entity first, so the call is not reached.
 */
export interface SeoMetaOverrideCommandPort {
  /**
   * Validates the rows against stored data (keys, ids, languages, values) and, unless `dryRun`,
   * runs one `seo_meta_override.import` Command over the accepted rows. Refusals are in the report,
   * never thrown; a file-level problem (too many rows) is `422 VALIDATION_FAILED`. `dryRun` is a
   * read and runs no Command. Nothing changed ⇒ no Command, `importId: null`.
   */
  importOverrides(
    rows: readonly SeoMetaSheetRow[],
    options: AggregateCommandOptions & { dryRun: boolean; fileName?: string },
  ): Promise<SeoMetaImportReport>;
}
```

The undo is `seo`'s admin route (`contracts/admin-api.md`), not a port method: nobody but `seo`'s
own screen asks for it (YAGNI; the port gains it additively if a caller appears).

## 3. `SeoProductMetaWritePort` — unchanged

Its validation already accepts `ogImageUrlSchema` paths. `catalog` calls it from the import Command
as it does from the save.

## 4. `CatalogBulkImportPort` (owner `catalog`) — additive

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
): Promise<BulkImportReport>;
exportScopedValues(): Promise<ScopedValuesExport>; // ScopedValuesExport gains `globalColumns?`
```

Doc block of `importProducts` gains one sentence: *"`seo:<field>` cells are written only with
`writeSeo`, through `seo`'s write port inside the row's Command; with `seo` absent they are refused
`not_supported` and the rest applies."*

## 5. `BulkImportReport.warnings` (owner `contracts`) — two members added

`{ kind: 'seo_columns_ignored'; columns: string[]; cells: number; profileSetting: 'allowSeoColumns' }` and
`{ kind: 'seo_display_length'; column: string; limit: number; rows: number; firstRows: number[] }`.
The admin products import renders unknown kinds generically, so an older admin is not broken.

## 6. Constants (`packages/contracts/src/seo.ts`)

`SEO_TITLE_DISPLAY_LENGTH = 60`, `SEO_DESCRIPTION_DISPLAY_LENGTH = 160` (the resolver's `TITLE_MAX`
/ `DESCRIPTION_MAX` import them), `SEO_META_SHEET_ROWS_MAX = 50_000`,
`SEO_META_IMPORT_UNDO_DEPTH = 20`, `SEO_META_SHEET_COLUMNS` (the header of §1 of the sheet).

## 7. Manifest edges

| Module | Edge | Kind | `whenAbsent` |
| --- | --- | --- | --- |
| `import_export` | `seoMetaOverrideReadPort` | `degrades-without` | "The import/export centre stops offering the SEO metadata entity and the products file carries no SEO columns; every other entity is unaffected." |
| `import_export` | `seoMetaOverrideCommandPort` | `degrades-without` | "The import/export centre stops offering the SEO metadata import and refuses a products file with SEO columns; every other entity is unaffected." |
| `catalog` | `seoMetaOverrideReadPort` | `degrades-without` | "The products export carries no SEO columns." |
| `catalog` | `seoProductMetaWritePort` (existing, `refuses-without`) | — | sentence extended: "…; a products import's SEO cells are refused per cell while SEO is off, its other cells apply." |

`seo`'s own `dependencies` are unchanged (`auth`, `catalog`, `cms`); the import service reads
categories and CMS pages through the ports it already resolves and sales channels through the
kernel's `salesChannelResolutionPort`.

## 8. Error codes

`seo` manifest `errorCodes` gains `SEO_META_IMPORT_NOT_REVERTIBLE` (`409`, details `{ importId }`),
with sentences in `packages/modules/seo/i18n/{en,pl}.json` (`errors.SEO_META_IMPORT_NOT_REVERTIBLE`).
Row and cell refusal codes of the sheet (`not_found`, `ambiguous_key`, `invalid_entity_type`,
`product_in_products_file`, `invalid_language`, `DUPLICATE_IN_FILE`, `too_long`, `unsafe_url`,
`not_emptyable`) are report codes, translated by the admin's import report from
`packages/modules/import_export/i18n/{en,pl}.json`, like the products file's cell codes.
