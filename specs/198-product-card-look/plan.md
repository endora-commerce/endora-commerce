# Implementation Plan: Product card look and carousel caption alignment

**Branch**: `feat/198-product-card-look` | **Date**: 2026-12-04 | **Spec**: [spec.md](spec.md)

## Summary

The product listing card (`catalog.ProductSlider`, `catalog.ProductGrid`) gains the post card's
look options (`blog.LatestPosts`, T189) under the same names, plus a name line height (custom px
only) and a description tone. `cms.Carousel` gains a per-breakpoint "Align captions" toggle that
reserves two caption lines in its image slides. Everything is written as root classes and CSS
custom properties read by the stylesheet, so the published page is decided by CSS alone, and
nothing changes when nothing is set. See [research.md](research.md) D-1…D-10.

## Technical Context

**Language/Version**: TypeScript 5.x strict, React 19
**Primary Dependencies**: `@puckeditor/core`, `@endora-commerce/page-builder-core` (existing)
**Storage**: page JSON (block props) — no migration
**Testing**: Vitest + Testing Library in `packages/cms-components` (`pnpm --filter @endora-commerce/cms-components test`)
**Target Platform**: storefront (Next.js SSR) and the admin's Puck editor canvas
**Project Type**: web — shared component package + module i18n/docs
**Constraints**: unset → identical markup; CSS-only per-breakpoint behaviour; no new dependency
**Scale/Scope**: 3 blocks, ~14 props, 1 stylesheet section

## Constitution Check

| Principle | Status |
| --- | --- |
| I Modular | Blocks stay in `cms-components`; labels in each owning module's i18n (catalog, cms). ✅ |
| II API-first | No API shape changes; block props are typed in `component-types.ts`. ✅ |
| III TDD | Each FR has a failing test first (traceability below). ✅ |
| IV YAGNI / deps | No new dependency; rejected options listed in spec R-5. ✅ |
| VII SEO/perf | SSR-safe CSS; no layout shift (FR-014). ✅ |
| VIII English | Code, spec, docs EN; PL only in i18n and translated docs. ✅ |
| IX UI reuse | Post card's fields, helpers and icon reused; icon moved to a shared file. ✅ |
| XII–XVII | Not affected (no channel reads, no writes, no module toggles). ✅ |

## Project Structure

```text
specs/198-product-card-look/{spec,plan,research,data-model,quickstart,tasks}.md
packages/cms-components/
  src/schema/component-types.ts                 # new props
  src/components/card-more-icon.tsx             # NEW — icon shared by post and product cards
  src/components/LatestPosts.tsx                # uses card-more-icon
  src/components/catalog/product-listing-parts.tsx  # fields, productListingLook(), resolveFields helper
  src/components/CmsProductCard.tsx             # name text style, more icon/weight, summary class
  src/components/ProductSlider.tsx, ProductGrid.tsx  # root classes/vars, resolveFields
  src/components/ContentSlider.tsx              # alignCaptions field → CarouselShell
  src/components/carousel/CarouselShell.tsx     # captions-<tier> classes
  styles/cms-components.css                     # listing look + caption alignment rules
  src/components/product-card-look.test.tsx     # NEW
  src/components/carousel/align-captions.test.tsx  # NEW
packages/modules/catalog/i18n/{en,pl}.json, packages/modules/cms/i18n/{en,pl}.json
packages/modules/catalog/docs/catalog.md, packages/modules/cms/docs/cms/index.md (+ docs/i18n/pl, translation-cache)
.changeset/198-*.md
```

## Requirement → test traceability

| FR | Test |
| --- | --- |
| FR-001, 002, 003, 004, 007, 015 | `product-card-look.test.tsx` — `productListingLook` classes/vars per tier and editor tier; nothing set → no class/style on either block's root |
| FR-005 | same — name span carries size per tier; line height only with Custom; weight kept |
| FR-006 | same — showcase link: end class, icon after label, weight, accessible name unchanged |
| FR-008, 009 | same — summary class; `resolveFields` hides fields per style/line/Custom |
| FR-010–014 | `align-captions.test.tsx` — classes per tier, editor tier, grid layout, field offered; CSS rule presence in the stylesheet |
| FR-016 | existing block i18n parity tests over the new keys |
| SC-005 | `option-parity`-style assertion: shared fields equal to `LatestPosts`' (label, options) |

## Delivery order (one MR, R-6)

1. Types + shared icon (refactor, LatestPosts tests stay green).
2. Product card look (tests → helpers → CSS → both blocks).
3. Caption alignment (tests → shell → field → CSS).
4. i18n, docs EN/PL, changesets, `build:packages`, typecheck, lint, package tests.

## Risks

- `lh` unit / `:has()` — supported by every browser the storefront targets (Baseline 2023); without
  them captions simply render as today.
- Product slider's `resolveFields` must keep host pickers (it filters the given fields, as today).

## Complexity Tracking

None.
