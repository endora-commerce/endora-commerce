# Contract: admin API and admin surfaces

## 1. Import/export centre (`import_export`)

| Method & path | Permission | Change |
| --- | --- | --- |
| `GET /api/v1/admin/import-export/entities` | any centre code | lists `seo-meta` while `seo` is present and the caller holds `catalog:write` |
| `GET /api/v1/admin/export/seo-meta.csv` | `catalog:write` | new entity (the parametric route; slug matches `FILENAME_RE`); UTF-8 with a byte order mark |
| `POST /api/v1/admin/import/seo-meta?dryRun=true\|false&fileName=…` | `catalog:write` | new **static** route, `text/csv`, body ≤ 10 MiB (the products route's limit); `fileName` (1–255 characters, as for URL redirects) names the import in the list of recent imports; answers `importExportImportReportSchema` mapped as `contracts/seo-meta-sheet.md` §6 |
| `POST /api/v1/admin/import/:entity` (all, products included) | unchanged | a `text/csv` body that fails a strict UTF-8 decode ⇒ `400 VALIDATION_FAILED`, `details[{ path: 'body', issue, code: 'not_utf8', row }]` naming the first such CSV row (header = row 1); U+FFFD in a cell is valid and accepted; a JSON string body is read as text as before, a JSON body that is not a string ⇒ `400 VALIDATION_FAILED`; the module's `text/csv` parser moves from `parseAs: 'string'` to `'buffer'` so the bytes reach the fatal decoder, and the admin screens send the file as its bytes (rulings of 2026-12-23) |
| `POST /api/v1/admin/import/products?profileId=&dryRun=` | `catalog:write` | report may carry `seo_columns_ignored` / `seo_display_length` warnings; `400` when the profile allows SEO columns, `seo` is off and the header names them; `403` for a narrowed administrator, as today |
| `GET /api/v1/admin/export/products.csv?columns=all\|catalog\|seo` | `catalog:read` | `columns` new (default `catalog`, byte for byte today's export, coordinator ruling 2026-12-23); `all` and `seo` add the SEO columns while `seo` is present; `422 IMPORT_EXPORT_TOO_MANY_COLUMNS { columns, limit: 500 }` only when SEO columns take `all` past 500 (or `seo` is above 500) — `catalog` never; other entities ignore `columns`; UTF-8, with a byte order mark for `all` and `seo` only; `403` for a narrowed administrator, as today |
| `POST`/`PATCH /api/v1/admin/import-export/profiles[/:id]` | `catalog:write` | body accepts `allowSeoColumns: boolean`; `import_profile.create` / `.update` audit it |
| `GET /api/v1/admin/import-export/profiles[/:id]` | `catalog:write` | answers `allowSeoColumns` |

The sheet is not refused to a narrowed administrator (`refusedToNarrowedProductScopes: false`): it
carries no product (spec FR-046).

## 2. SEO imports (`seo`)

| Method & path | Permission | Command |
| --- | --- | --- |
| `GET /api/v1/admin/seo/meta-imports` | `catalog:write` | — the 20 most recent imports: `{ id, createdAt, fileName, importedByAdminUserId, importedByName, counts, revertible, undoStatus, revertedAt }`; the name is `null` while `admin_users` is off or for a non-human actor *(2026-12-23, PR-3)* |
| `POST /api/v1/admin/seo/meta-imports/:id/revert` | `catalog:write` | `seo_meta_override.import.revert` → `{ reverted, conflictCount, conflicts: [{ entityType, entityId, key, language, reason }], undoStatus }`, at most 1 000 conflicts listed, all counted *(2026-12-23, PR-3)*; `key` is what the export writes into the sheet's `key` column, `null` when the page is gone *(2026-12-23)*; `409 SEO_META_IMPORT_NOT_REVERTIBLE` once `reverted` / `partially_reverted` or beyond the 20 most recent; `404` for an unknown id |

Schemas in `packages/contracts/src/seo.ts` (`seoMetaImportListResponseSchema`,
`seoMetaImportRevertResponseSchema`). With `seo` off both answer `503 MODULE_DISABLED` (registration
seam).

## 3. Admin surfaces

- **Import profile dialog** (`packages/modules/import_export/src/admin/components/ImportProfileDialog.tsx`):
  a checkbox **Allow SEO metadata columns** with help text *"Lets this profile write product SEO
  titles, descriptions and Open Graph values. Leave it off for recurring synchronisations so
  hand-written SEO texts are never overwritten."*; hidden while `seo` is not present; the profiles
  list shows a small "SEO" badge on opted-in profiles.
- **Products export**: a choice of *Catalog only* (preselected, no `columns`), *Catalog and SEO*
  (`columns=all`) and *SEO only* (`columns=seo`), shown only while `seo` is present; the `422`
  sentence offers the partial exports (*SEO only* refused offers *Catalog only* alone).
- **Products import report** (`ProductsImport.tsx`): renders `seo_columns_ignored` (naming the
  profile setting that would allow them) and `seo_display_length` (column, rows, first row numbers).
- **Generic import** of `seo-meta` (`ImportExportPage.tsx`): dry run first, then **Apply**, as the
  products import does; counts by outcome, refused rows and cells, warnings; after apply a link
  *"Undo is available on the SEO screen"* to `/seo#recent-imports`.
- **SEO screen** (`packages/modules/seo/src/admin/pages/SeoPage.tsx`): a **Recent imports** section —
  admin-kit data table (time, file, counts, status) and an **Undo import** button with a
  confirmation dialog stating the counts; conflicts listed after the undo; empty, loading, error and
  read-only states. Designer review before merge.
- **Command palette**: no new action. English words go in the manifest `keywords` of `seo`'s
  `open-seo` and `import_export`'s `open-import-export-center` (`'seo import'`, `'seo export'`,
  `'meta'` where absent); Polish words go in the bundles under their `keywordsKey`
  (`actions.openSeo.keywords`, `actions.openCenter.keywords`) in `pl.json` — "import SEO",
  "eksport SEO", "metadane" — with the matching `en.json` entries
  (`specs/conventions/module-admin-surfaces.md`, palette item 3).
