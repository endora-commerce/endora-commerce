# Research: Product card look and carousel caption alignment

All decisions below are taken from code on `origin/master` 2eedcb76e. None is open.

## D-1 — Where the product card's look is written

**Decision**: a pure function `productListingLook(props, tier)` in
`catalog/product-listing-parts.tsx` returns `{ classes, vars }` for the listing's **root**
(`BoxStyled`'s `className` / `style`, in both `ProductSlider` and `ProductGrid`). CSS rules under
those classes restyle every `.cmsc-pb-product-card` inside. Published (`tier === null`) a value per
breakpoint is written as `--x`, `--x-md`, `--x-lg` and read from 768 / 1024 px up; in the editor
the previewed tier's value only, as `--x`.

**Rationale**: it is exactly `latestPostsLook` (`LatestPosts.tsx`, T189), so the published page
is decided by CSS alone (no hydration difference), and nothing is written when nothing is set
(FR-015). One root per listing, not one inline style per card.

**Alternatives rejected**: props threaded into `CmsProductCardView` and written inline per card —
the slider's published render resolves a tier in JS (`useViewportBreakpointTier`), which would put
per-breakpoint values behind hydration; and 24 cards would each carry the same style.

## D-2 — Names and values

**Decision**: the post card's field names, labels, values and defaults where the concept is shared:
`cardRadius`, `imageRatio`, `hoverZoom`, `cardTitleSize` / `cardTitleSizePx`, `readMoreIcon`,
`readMoreAlign`, `readMoreWeight`, `cardPadding` / `cardPaddingPx`, `cardTextPadding` /
`cardTextPaddingPx`. Product-only: `cardTitleLineHeight` (R23 T435 rule: offered with a custom px
size only, `lineHeightField`) and `cardSummaryTone: 'muted' | 'text'`.

**Rationale**: R-1, SC-005; the listing already shares `cardTitleWeight` with the post card.

## D-3 — Name size and line height

**Decision**: `textStyleAttrs` (`text-style.ts`, used by `cms.LinkList` titles) on the name element,
with the name's weight passed through it, so size, weight and line height share one per-tier
mechanism. With no size and no line height chosen, the name renders as today (the existing inline
`nameWeight` path).

## D-4 — Image ratio

**Decision**: `createAspectRatioField({ defaultRatio: '1:1', allowAuto: false })`, sanitised by
`sanitizeRatio`, written as `--cmsc-product-ratio(-md|-lg)` and read by
`.cmsc-pb-product-listing--ratio .cmsc-pb-product-card__media { aspect-ratio: var(...) }`. The
image keeps today's inset (`max-width/max-height: 70%`, `object-fit: contain`) — FR-003, R-5.

## D-5 — Corners

**Decision**: `CORNER_RADIUS_FIELD` and `mediaRadiusPx` (the post card's). On the bordered styles
the radius is the card's (its `overflow: hidden` clips the image); on the showcase style, which has
no card box, it is the image frame's — today 8 px in both cases.

## D-6 — Card and text padding

**Decision**: `gapField` / `gapPxField` with `gapCss` per tier. The text padding sets top and sides
of the card body; its fallback for an unset tier is each card style's own (12 px; showcase 16 px top
and 0 sides; compact 8 px), written in CSS as `var(--x, <style's today>)`, so a value set from one
breakpoint up leaves the breakpoints below as today.

## D-7 — Card link icon

**Decision**: move `MORE_ICON_PATHS` and the icon `<svg>` from `LatestPosts.tsx` to a shared
`card-more-icon.tsx` (Principle IX) and use it in both cards. Icon after the label only (R-5).

## D-8 — Description tone

**Decision**: `cardSummaryTone: 'text'` adds `cmsc-pb-product-listing--summary-text`, whose rule
sets `.cmsc-pb-product-card__summary { color: inherit }` — the colour the name already inherits.
Unset or `muted` writes nothing. The field is offered only when the card shows the summary
(`cardTextLine === 'summary'`, or `default` with the showcase style).

## D-9 — Caption alignment

**Decision**: `alignCaptions?: boolean | ResponsiveProp<boolean>` on `cms.Carousel`
(`ContentSliderProps`), a `createToggleField` with `PB_RESPONSIVE_METADATA` (precedent
`equalItemHeight`). `CarouselShell` gains `alignCaptions` and adds
`cmsc-pb-carousel--captions-<sm|md|lg>` for each tier where it resolves to `true` (editor: the
previewed tier's, as `hiddenTiers` does for arrows). CSS in the matching media range (the
`arrows-off-*` ranges) gives each image slide's caption text `min-height: 2lh`,
`-webkit-line-clamp: 2` with an ellipsis. The rule targets the sized text span when there is one
and the caption itself otherwise (`:not(:has(> .cmsc-pb-carousel-image__caption-text))`), so `lh`
always resolves against the font that draws the text.

**Rationale**: CSS only — server render and hydrated page agree (FR-014); `lh` follows the caption's
own size per breakpoint (spec US3-5). Clamped text stays in the DOM, so assistive technology reads
it in full (FR-012).

**Alternatives rejected**: measuring the tallest caption in JS (layout shift after hydration, re-run
per breakpoint and page); a per-slide option (R-4); a px minimum height (R23).

## D-10 — i18n and docs

**Decision**: field labels in `packages/modules/catalog/i18n/{en,pl}.json`
(`blocks.productSlider.*`, `blocks.productGrid.*`) and `packages/modules/cms/i18n/{en,pl}.json`
(`blocks.contentSlider.*` / the carousel's key prefix) — the pattern of commit 5e2bc7ae8. Docs in
`packages/modules/catalog/docs/catalog.md` and `packages/modules/cms/docs/cms/index.md`, with the
Polish copies under `docs/i18n/pl/` and their translation-cache entries.
