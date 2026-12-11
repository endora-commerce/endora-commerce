# Quickstart: Quote line editing

## Prerequisites

```bash
bash scripts/setup-worktree.sh        # if node_modules is missing
pnpm run build:packages               # after every package edit, before backend/admin runs
pnpm run dev:infra:test               # for [PG] tests
```

## Targeted test runs (never the full suite)

When `packages/platform/src/migrations/**` is touched (PR 2's core settings migration), also run:

```bash
pnpm --filter @endora-commerce/platform exec vitest run src/db/platform-schema.test.ts
```

```bash
# contracts + pure helpers
pnpm --filter @endora-commerce/contracts exec vitest run src/quote-requests.test.ts src/line-groups.test.ts src/catalog-product-link-kinds.test.ts src/document-templates.test.ts src/settings.test.ts src/admin-contributions.test.ts
pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/separator-placement.test.ts src/backend/services/line-attribute-values.test.ts src/backend/services/line-catalog.test.ts src/backend/line-settings.test.ts src/backend/document/quote-lines.test.ts
pnpm --filter @endora-commerce/mod-document-templates exec vitest run src/backend/rendering/items-table.test.ts
# [PG]
pnpm --filter backend exec vitest run test/integration/quote_requests/line-description.test.ts test/integration/quote_requests/conversion-consolidation.test.ts test/integration/quote_requests/separators.test.ts test/integration/quote_requests/off-state.test.ts
pnpm --filter backend exec vitest run test/contract/catalog/product-links.test.ts test/contract/catalog/products-admin-list-filters.test.ts
pnpm --filter backend exec vitest run test/contract/settings/admin-set-value.contract.test.ts test/integration/settings/boot-time-sync.test.ts test/integration/settings/reference-source-migration.test.ts test/contract/quote_requests/line-settings-validator.test.ts
pnpm --filter backend exec vitest run test/integration/document_templates/quote-line-description-detail-migration.test.ts
# UI
pnpm --filter admin exec vitest run test/modules/quote_requests/RfqDetail.lines.test.tsx test/kit/kit-product-browser.test.tsx test/kit/kit-product-browser-filters.test.tsx test/modules/settings/setting-row-reference-input.test.tsx test/modules/catalog/AttributeReferenceInput.test.tsx
pnpm --filter storefront exec vitest run test/account/quote-offer-lines.test.tsx
```


## Manual walk (spec Independent Tests)

1. **Settings**: Settings → Quote requests.
   - *Line attribute columns*: search and pick two attributes by their labels, then reorder them.
     An attribute already chosen is not offered again.
   - *Kind attribute*: only single-select attributes are offered. Pick one, save, then try *Clear*.
   - Delete one chosen column attribute in the catalogue. The Settings row shows it as *Unavailable*
     until you remove it.
2. **Catalogue**: open product P1 → Links → add two *Accessory* links (A1, A2). Check P1's storefront
   page and `GET /api/v1/catalog/products/P1/links`: no accessory appears.
3. **Create quote**: New quote → *Add products* → filter by one product attribute and by two variant
   attributes (size L + colour red). A product whose L and red are on different variants is **not**
   listed. Then pick 5 products across
   two pages with different quantities → *Selection* → change one quantity, remove one → confirm. Lines
   arrive in pick order with their quantities. The accessory panel lists A1 and A2 for P1. Add A1 (qty 3),
   which lands after P1; dismiss A2.
4. **Describe and separate**: write a description on two lines; insert two separators (one ungrouped,
   one in a group); drag one. Each line shows a thumbnail, the product code, two attribute cells and the
   product link. The kind summary sums to the net of the priced lines (the net total when all are priced).
5. **Share** (every product line priced): no refusal from separators.
6. **Customer**: the offer shows descriptions (labelled, after the note) and separators at the same
   positions; no thumbnail, no kind summary. Edit a pending request (remove the line after a separator):
   the separator stays before the next line.
7. **PDF**:
   - The built-in layout shows the description under the line, and the separators.
   - A template grouped by an attribute shows no separators.
   - A template created before the upgrade, with its detail row switched on, shows the description in
     that row.
   - A template whose detail row was off, or full with 8 entries, is unchanged.
8. **History**: description and separator changes are listed old → new.
9. **Convert to basket**: no separator line; quantities as quoted.
10. **Module off** (`/platform/modules`):
    - The quote screens, the two settings rows and the new routes are gone.
    - The product editor still edits accessory links.
    - Switch the module back on: the settings values are back.
    - As an admin with `settings:write` but without `catalog:read`, the two rows show a read-only count.
