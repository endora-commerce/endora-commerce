# Quickstart: verifying bulk SEO metadata import and export

Prerequisites: `pnpm run build:packages`, `pnpm run dev:infra`, `pnpm run setup`, `pnpm run dev`;
an administrator with `catalog:write`; two sales channels `pl_retail` (`pl-PL`, `en-US`) and
`pl_b2b`; a few products sold in both; a category `drills` and a CMS page `about-us`.

## 1. Product SEO in (US1)

1. Import / Export → Import profiles → create *Magento migration*, tick **Allow SEO metadata
   columns**. The audit log shows `import_profile.create` with `allowSeoColumns: true`.
2. Upload:

   ```csv
   sku,seo:title,seo:title@pl_retail/pl-PL,seo:description@pl_b2b,seo:ogImageUrl
   SKU-001,Drill X — 18 V cordless drill with two batteries and a case,Wiertarka X,NULL,/media/x.jpg
   ```

   Dry run: 1 row to import; a `seo_display_length` warning on `seo:title` (over 60); `NULL` counted
   on `seo:description@pl_b2b`. Apply. The product editor's SEO section shows each value at its
   scope; the audit entry `product.scoped_values.import` names `seo:title@G`,
   `seo:title@CL:<pl_retail id>/pl-PL`, …; `product.updated.v1` has `seo` in `changedFields`.

## 2. Round trip (US2)

Export products: the four SEO columns are present. Import the file unchanged with any profile:
`imported: 0`, no new audit entry.

## 3. Recurring sync is safe (US3)

Create *PIM nightly* without the choice; import the file with a changed `seo:title`. The report
carries `seo_columns_ignored`; the product's SEO title is unchanged.

## 4. Category and CMS sheet (US4, US5)

1. Export **SEO metadata**: one row per override with `id`.
2. Upload:

   ```csv
   entity_type,key,language,title,description,ogImageUrl
   category,drills,pl-PL,Wiertarki akumulatorowe,Wiertarki do domu i warsztatu,
   cms_page,about-us,en-US,About us,INHERIT,javascript:alert(1)
   product,SKU-001,pl-PL,x,,
   ```

   Dry run: row 2 `created`; row 3 `created` with `ogImageUrl` refused `unsafe_url`; row 4 refused
   `product_in_products_file`. Apply. SEO screen → Recent imports lists it.
3. Edit the category override in the SEO editor, then **Undo import**: the CMS override is removed,
   the category override is listed as a conflict and kept. Undo again: `409
   SEO_META_IMPORT_NOT_REVERTIBLE`.

## 5. Off (US6)

Switch `seo` off on the platform modules screen. Export products: no SEO columns. Import the file
of step 1: `400`, header issues naming the SEO columns. The centre no longer lists **SEO
metadata**; `GET /api/v1/admin/seo/meta-imports` answers `503 MODULE_DISABLED`; the profile dialog
hides the choice. Switch it back on: everything is as before.
