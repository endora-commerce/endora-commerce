# Feature Specification: Variant picker and variant gallery

**Feature directory**: `specs/223-variant-gallery/`
**Issue**: #377 (storefront product page for configurable products)
**Status**: Draft
**Prerequisite**: #3558 (a line names its variant, the order keeps its SKU and label) and #3579 (the
values of a variant are checked, and a variant is `offered` when they tell a buyer which one it is).
**UI**: `picker-ui.md` describes the controls, copy and states. This spec defines the data and the
rules behind them.

## What already works (not in scope)

- A variant has its own price: fixed, a percentage, or an amount relative to the product, in every
  price book (`specs/pricing/current-model.md:54,65-66`). The price is edited in the product
  editor's Pricing tab.
- `?variant=<sku>` selects a variant on the server. The canonical address is the product without
  parameters (`storefront/app/(catalog)/p/[slug]/page.tsx:148-161`).

## User scenarios

### US1: Choose a variant by its options (P1)

A buyer opens a configurable product. They see one group per axis, labelled in the shop language,
and they choose a value in each group. The price, stock, SKU and buy buttons follow the choice. The
picker works without JavaScript, and every complete choice has its own address.

1. **Given** a product with axes Colour (Red, Blue) and Size (S, M) and three variants (Red-S,
   Red-M, Blue-M), **when** the buyer chooses Blue, **then** S is shown as not available with that
   choice, and the price shown is the lowest price among the Blue variants.
2. **Given** the same product, **when** the buyer completes the choice Red + M without JavaScript,
   **then** the server redirects to `?variant=<Red-M sku>` and the page shows that variant's price,
   stock and SKU.
3. **Given** an axis option label "Czerwony" in Polish, **when** the page is in Polish, **then** the
   group shows "Kolor: Czerwony". A raw attribute key is never shown.
4. **Given** `?variant=` with a SKU that is unknown or deleted, **when** the page opens, **then** it
   answers 200 with nothing chosen and the notice from `picker-ui.md` §2.

### US2: See the right price and stock before and after choosing (P1)

1. **Given** no choice and variants that cost different amounts, **then** the price shows the
   lowest of them with "from, depending on the variant", and stock reads "Availability depends on
   the variant".
2. **Given** all variants cost the same, **then** no "from" is shown.
3. **Given** a complete choice, **then** price, stock and "notify me" are the variant's. The
   notify request carries the `variantId`.

### US3: See the images of the chosen variant (P2)

1. **Given** the operator assigned images 2 and 3 to the Red variants, **when** the buyer chooses
   Red, **then** the gallery shows images 2 and 3 in gallery order.
2. **Given** a variant with no images assigned, **when** it is chosen, **then** the whole gallery
   shows.
3. **Given** a shared link `?variant=<sku>`, **then** the link preview image is that variant's
   opening image.

### US4: Assign images to variants (P2)

1. **Given** a gallery and 40 variants, **when** the operator sets image 2 to "Colour: Red", **then**
   one audited write links image 2 to the 8 red variants.
2. **Given** an image is deleted from the gallery, **then** no variant points to it any more.
3. **Given** a product is duplicated, **then** the copy's variants name the copy's images.

### Edge cases

- **One live variant.** It is chosen automatically and the axes are shown as text.
- **An axis with one value.** It is shown as text and counts as chosen.
- **No live variant.** No picker and no buy buttons. Such a product cannot be bought (#3558).
- **A variant without a value on some axis (old data).** It does not appear in the picker.
  `?variant=` still opens it.
- **Two variants with the same values.** Neither is `offered`, so the picker has neither and
  `?variant=` opens each.
- **Every image a variant names is hidden in this channel.** The whole visible gallery shows.

## Functional requirements

| FR | Requirement | Test |
|---|---|---|
| FR-001 | The product detail carries `variantAxes`: every variant axis of the product's attribute set, in the set's order, with its label in the request language and its value type. | `catalog/src/backend/services/variant-choice.test.ts` |
| FR-002 | `options` holds only values that an offered variant has. A value of an option list has its label and the list's order; any other has the label `null`, is in ascending order and is formatted by the shop. | same |
| FR-003 | Each variant carries `values` (one text per axis), `offered`, on the product page's own read `price` for this viewer (or null), and, from PR G, `galleryItemIds`. | same; `backend/test/integration/price_lists/product-page-variant-prices.test.ts` |
| FR-004 | All variant prices come from **one** batched resolution in the detail read (`resolveLinePrices`, quantity 1). The chosen variant keeps its own second read, which carries the price before a sale and the list price. | same (matches `resolveLinePrice` per variant) |
| FR-005 | Stock per variant comes from the inventory's storefront answer (`variants[]`) and nowhere else. `ProductVariant.stockLevel` is no longer read by the storefront. | `backend/test/integration/inventory/shared-variant-stock.test.ts`; `storefront/test/catalog/product-page-variant-choice.ssr.test.tsx` |
| FR-006 | `resolveSelection(axes, variants, query)` (a pure function) turns `?variant=` and `?opt.<axisKey>=` into a state: none, partial or full. It reports the missing axes and, for every option, its state against the other choices: available, out of stock, or not in this combination. `?variant=` wins over `opt.*`. | `storefront/test/catalog/variant-selection.test.ts` |
| FR-007 | A complete `opt.*` choice redirects (307) to `?variant=<sku>`. An unknown or deleted `?variant=` renders 200 with no choice and a notice. | `storefront/test/catalog/product-page-variant-choice.ssr.test.tsx` |
| FR-008 | No-selection rule: price is the lowest charged price among the variants that fit the current choices, labelled "from" only when those prices differ; stock is "depends on the variant" where each variant has its own; the SKU strip shows the product SKU. One live variant, and axes with a single value, are chosen automatically. | same |
| FR-009 | Buy, quote, one-click and list actions with an incomplete choice are refused with `PRODUCT_VARIANT_REQUIRED` (#3558). The page shows the way to buy once the choice is complete, and until then says what is still to choose. | the suites of #3558; same |
| FR-010 | `StockBadge` and `NotifyWhenAvailableDialog` take the selected variant's stock and `variantId`. | same |
| FR-010a | A choice in progress (`?opt.*`) is not indexed, its canonical is the product, no link leads to it and it is in no sitemap. An unknown axis or value in the address is ignored. | `storefront/test/seo/product-head-share.test.ts`; `variant-selection.test.ts` |
| FR-010b | A new choice that no variant has together with an older one takes the older one back, and the page says which, in text a screen reader reads out. | `variant-selection.test.ts`; `product-page-variant-choice.ssr.test.tsx` |
| FR-011 | A variant may name any images of its product's gallery. One image may serve many variants. An image is never copied. | `backend/test/integration/catalog/variant-gallery-model.test.ts` |
| FR-012 | Shown set: the union of images named by the variants that fit the current choices, in gallery order, without images hidden at the request's channel and language. When that set is empty, the whole visible gallery shows. | `storefront/test/catalog/gallery-for-selection.test.ts` |
| FR-013 | Opening image: the holder of the `base_image` role at the request's scope when it is in the shown set, else the first image of the set. With no choice, `base_image` as today. | same |
| FR-014 | Links are written by one audited Command on the product, `product.variant_media.update` (one image, the set of variants it is for), with `before`/`after` and the product row locked. It emits `product.updated.v1` with `changedFields: ['media']`. | `catalog/src/backend/services/variant-media-command.test.ts`; `backend/test/integration/catalog/variant-media-audit.test.ts` |
| FR-015 | Deleting a gallery item or a variant removes its links in the same transaction. `gallery_item.delete` records the linked variant ids in `before`. Gallery create and delete now emit `product.updated.v1 ['media']`, which they do not today (`gallery.service.ts:86-101`). | `variant-gallery-model.test.ts`; `gallery-media-command.test.ts` |
| FR-016 | Duplicating a product copies the links, mapped to the copy's variants and images. | `catalog/src/backend/services/catalog-admin-duplicate.test.ts` |
| FR-017 | A page with `?variant=` uses the variant's opening image as `og:image`. The canonical stays the product. | `storefront/test/seo/variant-share-image.test.ts` |
| FR-018 | Feed items at variant granularity carry the variant's shown set (FR-012 without a scope language beyond the feed's), the link `?variant=<sku>`, and the variant's price. | `backend/test/integration/product_feeds/variant-items.test.ts` |
| FR-019 | Admin: a "Variant images" section on the Variants tab, as `picker-ui.md` §6. It saves immediately. Permission `catalog:write`. Strings in en and pl. | `admin/test/modules/catalog/product-editor-variant-images.test.tsx` |

## Out of scope, with the reason

- **ProductGroup structured data.** Google's `variesBy` accepts a closed list of schema.org
  properties (colour, size, material, pattern, suggested age, suggested gender). Our axes are free
  attributes and have no mapping to that list. Also, the product's own JSON-LD availability is
  always `InStock` today (`catalog-query.service.ts:3840`), so per-variant offers would be no more
  accurate. This is a follow-up: an attribute → schema.org property mapping, plus a real
  availability.
- **Products import and export of variant images.** The products import has no variant columns at
  all (`import_export/.../products.adapter.ts`). Variant import is a feature of its own.
- **Overlay write port.** The gallery has no write port (`contracts/src/catalog.ts:4005`, "Not
  offered: … the gallery"). Links without the ability to add the images would be half a
  capability. Overlays read the links through the additive fields of FR-003 and FR-018.
- **Images on basket, order, quote, list and comparison lines.** Today these show no product image,
  or the product's image (section "Surfaces" in `plan.md`). Follow-up.
- **Colour swatches.** Options have no colour value (`picker-ui.md`, decision 9).

## Success criteria

- SC-001: No raw attribute key or value appears on a product page (FR-001–003).
- SC-002: The number of price resolutions of a product page does not grow with the number of
  variants (FR-004).
- SC-003: After any delete or duplicate, a variant–image link never points to a missing row or to
  another product's row. This is held by foreign keys (FR-011, FR-015, FR-016).

## Assumptions

- The changes of #3558 and #3579 are merged first.
- The attribute set's order is the axis order the operator wants.
