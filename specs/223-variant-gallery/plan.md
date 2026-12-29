# Implementation Plan: Variant picker and variant gallery

**Spec**: `spec.md` · **Data model**: `data-model.md` · **UI**: `picker-ui.md` ·
**Prerequisite**: #3558, #3579

## Summary

`catalog` gives the product page everything the picker needs in the one detail read: the axes in
order with localised labels, each variant's values, whether it can be selected, its price, and its
images. The storefront resolves the choice on the server from `?variant=` or `?opt.*`. A small
client enhancer only changes the address. Variant images are links from a variant to items of its
product's gallery, written by one audited Command and removed by foreign keys.

## Technical context

- **Modules**:
  - `catalog`: new table, read, Command, admin section;
  - storefront;
  - `product_feeds`: variant items;
  - `inventory`: per-variant stock answer;
  - `price_lists`: unchanged, called through `resolveLinePrices`.
- **Dependencies**: none new.
- **Performance**:
  - one extra statement per product page for the links;
  - one batched resolution for the prices of all variants; the chosen variant keeps its own read;
  - axis and option labels come from `listAttributeViews`, which the detail read already loads.

## PR cut

| PR | Content | Files (estimate) | Risk |
|---|---|---|---|
| **P: picker** | FR-001–010b. Detail read: axes, values, prices in one batch. Contracts. Storefront: `resolveSelection`, `VariantOptions`, `VariantChoice`, the `opt.*` → `?variant=` redirect, the no-selection rule, stock and "notify me" per variant, en+pl messages. | 25–30 | **Medium**: this is the product page's main path. The prices in the detail read need an identity test against `resolveLinePrice`. |
| **G: gallery** | FR-011–019. Migration, entity, Command and route. Events on gallery create and delete. Duplicate. Admin "Variant images". Storefront shown set and opening image (`GallerySwitcher` `initialItemId`). `og:image`. Feeds: image, link and price per variant. | 25–30 | **Medium-low** for the additive table. **Medium** for feeds: the variant price is a new resolution path that needs an identity test (`pricing.md:124-130`). |

## Surfaces that show or send a line's picture

| Surface | Today | Here |
|---|---|---|
| Product page gallery | product gallery | **PR G** |
| `og:image` on `?variant=` | product image | **PR G** |
| JSON-LD images | product images, canonical page | none: canonical stays the product |
| Google and Meta feeds, variant items | product images, link and price | **PR G**: variant images, `?variant=` link, variant price |
| Basket line, checkout, approval | no product image (`CartLine.tsx:181-190`) | follow-up, through `describeVariants` |
| Mini-cart / "added" popup | count only, no lines (`MiniCartBadge.tsx`, `CartAddedPopup.tsx`) | none |
| Order, shop and admin; `productSnapshot.primaryAssetUrl` | none; always null (`order-service.ts:3163-3167`) | follow-up: snapshot the variant's opening image at placement |
| Order e-mail, invoice, quote PDF, return | no image | none |
| Quote admin thumbnails (`line-catalog.ts:145`) | product main image (spec 208 FR-010) | follow-up: variant-aware `primaryImageUrls` |
| Shopping list, quick order | no image | follow-up |
| Comparison, screen and PDF | product base image; comparisons are product-level | none |
| Search index and suggestions | null (`search-indexer.ts:1174`) | none |
| Sitemap images | product, social roles | none: no variant URLs |
| Listing cards, CMS product blocks | product primary image | follow-up, with the listing work |
| Ports | product-keyed `CatalogGalleryPort` | **PR G**: additive fields (`data-model.md` §3) |
| External API, webhooks | no variants, no lines | none |

## Where the data and the rules differ from `picker-ui.md`

1. **§0, "order history shows only the variant SKU".** It shows the product SKU, because the
   snapshot is never written and `OrderItemRows.tsx:46` falls back. Fixed by #3558.
2. **§2, "inactive, other channel".** Variants have no active flag and no channel scope. "Unknown"
   means not found, deleted, or another product's SKU. The copy still fits.
3. **§2, "variants with a missing axis value are left out".** They stay buyable through
   `?variant=`. The data marks them `offered: false`. `resolveSelection` must accept a full state
   that no option combination produces.
4. **Duplicate combinations exist in stored data.** New writes are refused (#3579); of the stored ones
   neither is offered.
5. **§4, opening image.** A server render uses "the `base_image` holder if in the set, else the
   first" (FR-013). "Keep the current image" is client state: the enhancer's `router.replace`
   re-renders from a server that does not know it. `GallerySwitcher` must keep its selected id
   across a prop change when the id is still in the set.
6. **§5, mini-cart line.** No mini-cart line list exists; it is only a count. The item applies only
   if one is built.
7. **§1, prices on chips.** These need every variant price on the server. FR-004 provides them in
   one resolution. With display mode `none` all are null.
8. **§6, "decided model" and "one Command per row"**: both match `data-model.md` §1 and FR-014.

## Constitution check

| Principle | Verdict |
|---|---|
| I. Modular | Pass. `catalog` owns the table and every write. Feeds read additive port fields only. |
| II. API-first | Pass. Contracts first, all additive. |
| III. TDD | Pass. Each FR names its test. |
| IV. Dependencies | Pass. None new. |
| VI. Naming | Pass. |
| VII. SSR / SEO | Pass. GET form, every state server-rendered, canonical unchanged. ProductGroup deferred with a reason. |
| VIII. English | Pass. |
| IX. UI reuse | Pass, per `picker-ui.md` "Primitives". |
| XI. Tenancy | Pass. Platform-global like `gallery_items` and `product_variants`. |
| XII. Channel scoping | Pass. `effectiveGallery` hiding at channel × language. Prices at the resolved channel. |
| XIII. Command Bus | Pass. `product.variant_media.update`. Gallery create and delete gain their event. |
| XIV. Custom fields | Not applicable (a relation). |
| XV. Overlay | Pass. Additive ports. |
| XVI. Command palette | Pass. No new screen. |
| XVII. Activation | Pass. No prices while `price_lists` is off. Feed parts only with `product_feeds`. Picker stock says nothing while `inventory` is off. |

Cross-cutting:
- permissions: existing `catalog:read` / `catalog:write`;
- i18n: en+pl;
- Settings: none;
- cache: `product.updated.v1 ['media']` drives storefront revalidation, search, sitemap, and a
  product-scoped price-surface mark (`price_lists/src/backend/index.ts:514-528`).

**Verdict: pass. Complexity Tracking: empty.**

## Decisions

1. A choice in progress is `?opt.<axisKey>=<value>` and redirects (307) to `?variant=<sku>` once
   complete. It must not become a crawl trap: see FR-010a.
2. No default variant. A single variant and an axis with a single value are chosen for the buyer.
3. A crossed-out option can be chosen; the older choice is taken back and the page says so. The form
   sends `was.<axisKey>`, the choice it was opened with, so the server knows which one is new.
4. An image no variant names shows only in the whole gallery. The admin offers "All variants" as one
   action and shows which images belong to no variant and which variants have no image.
5. Images are saved at once per image row, by one Command, as ids per variant.
6. The checks of variant values are #3579's.
7. ProductGroup structured data is a follow-up.
8. `og:image` on `?variant=` is the variant's opening image (PR G).
9. The price of a variant in a feed is #3571's; image and link per item stay with PR G.
10. No colour swatches: an option has no colour value.

## Simpler than `picker-ui.md`

- Until the choice is complete the page shows no buy buttons. The picker stands right above their
  place and says what is still to choose, so there is no button to press in vain and no error to show.
- Chips carry no price. The price above the picker follows the choice.
- The page says nothing of its own when a navigation fails; the browser does.
