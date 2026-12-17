# Contract: admin API and admin surfaces

## 1. Import/export centre (`import_export`)

| Method & path | Permission | Change |
| --- | --- | --- |
| `GET /api/v1/admin/import-export/entities` | any centre code | lists `seo-meta` while `seo` is present and the caller holds `catalog:write` |
| `GET /api/v1/admin/export/seo-meta.csv` | `catalog:write` | new entity (the parametric route) |
| `POST /api/v1/admin/import/seo-meta?dryRun=true\|false` | `catalog:write` | new **static** route, `text/csv`, body ≤ 10 MiB (the products route's limit); answers `SeoMetaImportReport` mapped as `contracts/seo-meta-sheet.md` §5 |
| `POST /api/v1/admin/import/products?profileId=&dryRun=` | `catalog:write` | report may carry `seo_columns_ignored` / `seo_display_length` warnings; `400` when `seo` is off and the header names SEO columns |
| `GET /api/v1/admin/export/products.csv` | `catalog:read` | carries SEO columns while `seo` is present |
| `POST`/`PATCH /api/v1/admin/import-export/profiles[/:id]` | `catalog:write` | body accepts `allowSeoColumns: boolean`; `import_profile.create` / `.update` audit it |
| `GET /api/v1/admin/import-export/profiles[/:id]` | `catalog:write` | answers `allowSeoColumns` |

## 2. SEO imports (`seo`)

| Method & path | Permission | Command |
| --- | --- | --- |
| `GET /api/v1/admin/seo/meta-imports` | `catalog:write` | — the 20 most recent imports: `{ id, createdAt, fileName, counts, revertible, undoStatus, revertedAt }` |
| `POST /api/v1/admin/seo/meta-imports/:id/revert` | `catalog:write` | `seo_meta_override.import.revert` → `{ reverted, conflicts: [{ overrideId, entityType, entityId, language, reason }], undoStatus }`; `409 SEO_META_IMPORT_NOT_REVERTIBLE`; `404` for an unknown id |

Schemas in `packages/contracts/src/seo.ts` (`seoMetaImportListResponseSchema`,
`seoMetaImportRevertResponseSchema`). With `seo` off both answer `503 MODULE_DISABLED` (registration
seam).

## 3. Admin surfaces

- **Import profile dialog** (`packages/modules/import_export/src/admin/components/ImportProfileDialog.tsx`):
  a checkbox **Allow SEO metadata columns** with help text *"Lets this profile write product SEO
  titles, descriptions and Open Graph values. Leave it off for recurring synchronisations so
  hand-written SEO texts are never overwritten."*; hidden while `seo` is not present; the profiles
  list shows a small "SEO" badge on opted-in profiles.
- **Products import report** (`ProductsImport.tsx`): renders `seo_columns_ignored` (naming the
  profile setting that would allow them) and `seo_display_length` (column, rows, first row numbers).
- **Generic import** of `seo-meta` (`ImportExportPage.tsx`): dry run first, then **Apply**, as the
  products import does; counts by outcome, refused rows and cells, warnings; after apply a link
  *"Undo is available on the SEO screen"* to `/seo#recent-imports`.
- **SEO screen** (`packages/modules/seo/src/admin/pages/SeoPage.tsx`): a **Recent imports** section —
  admin-kit data table (time, file, counts, status) and an **Undo import** button with a
  confirmation dialog stating the counts; conflicts listed after the undo; empty, loading, error and
  read-only states. Designer review before merge.
- **Command palette**: no new action; the `keywordsKey` bundles of `seo`'s `open-seo` and
  `import_export`'s `open-import-export-center` gain "SEO import", "SEO export", "meta" (en) /
  "import SEO", "eksport SEO", "meta" (pl).
