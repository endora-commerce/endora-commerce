# Tasks: Product card look and carousel caption alignment

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md), [data-model.md](data-model.md)
**Tests**: required (Principle III) — every test task is written and seen failing before its implementation task.

## Phase 1: Setup

- [x] T001 Add the new props to `ProductListingAdditions` and `ContentSliderProps` in `packages/cms-components/src/schema/component-types.ts` (data-model.md)
- [x] T002 Move the read-more icon from `LatestPosts.tsx` into `packages/cms-components/src/components/card-more-icon.tsx` and use it in `LatestPosts.tsx`; existing LatestPosts tests stay green

## Phase 2: User Story 1 — product card look (P1)

- [x] T003 [US1] Tests in `packages/cms-components/src/components/product-card-look.test.tsx`: `productListingLook` writes nothing when unset; radius, ratio (per tier, editor tier), zoom, card/text padding per tier; both blocks' roots carry them (FR-001–004, 007, 015)
- [x] T004 [US1] Tests: name size per tier and line height only with Custom; showcase link end/icon/weight with unchanged accessible name (FR-005, 006)
- [x] T005 [US1] Tests: `resolveFields` offers the read-more fields on showcase only, the px/line-height fields with Custom only; shared fields equal `LatestPosts`' labels and options (FR-009, SC-005)
- [x] T006 [US1] Implement fields and `productListingLook()` in `catalog/product-listing-parts.tsx`
- [x] T007 [US1] Apply the look on the root of `ProductSlider.tsx` and `ProductGrid.tsx`; extend both `resolveFields`
- [x] T008 [US1] `CmsProductCard.tsx`: name text style (`textStyleAttrs`), read-more icon and weight
- [x] T009 [US1] CSS for the listing look in `packages/cms-components/styles/cms-components.css`

## Phase 3: User Story 2 — description tone (P2)

- [x] T010 [US2] Tests: `cardSummaryTone: 'text'` adds the class; field offered only when the summary shows (FR-008)
- [x] T011 [US2] Implement the tone (field, class, CSS)

## Phase 4: User Story 3 — caption alignment (P2)

- [x] T012 [US3] Tests in `packages/cms-components/src/components/carousel/align-captions.test.tsx`: classes per tier published, previewed tier in the editor, grid layout, nothing when off, field offered on the Carousel (FR-010–014)
- [x] T013 [US3] `CarouselShell.tsx` `alignCaptions` option → `cmsc-pb-carousel--captions-<tier>`; `ContentSlider.tsx` field and pass-through
- [x] T014 [US3] CSS: two reserved lines, clamp with ellipsis, per media range

## Phase 5: Polish

- [x] T015 [P] Labels EN/PL in `packages/modules/catalog/i18n/{en,pl}.json` and `packages/modules/cms/i18n/{en,pl}.json` (FR-016)
- [x] T016 [P] Docs EN in `packages/modules/catalog/docs/catalog.md`, `packages/modules/cms/docs/cms/index.md`; PL copies and translation cache (FR-017)
- [x] T017 [P] Changesets `.changeset/198-*.md`
- [x] T018 `pnpm run build:packages`; typecheck, lint, `@endora-commerce/cms-components` tests, module i18n tests; fix any recorded read size the band refuses
- [ ] T019 Manual run of quickstart.md
