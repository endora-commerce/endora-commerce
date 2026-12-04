---
'@endora-commerce/cms-components': minor
---

**Product listing cards take the post card's look options, and the Carousel can align its captions.** `catalog.ProductGrid` and `catalog.ProductSlider` (`PRODUCT_LISTING_CARD_FIELDS`, `ProductListingAdditions`) gain `cardRadius`, `imageRatio` (per breakpoint, an aspect token or `w:h`, never `auto`), `hoverZoom`, `cardTitleSize` / `cardTitleSizePx` / `cardTitleLineHeight` (the line height with a Custom px size only), `readMoreAlign` / `readMoreIcon` / `readMoreWeight` (showcase card), `cardPadding` / `cardPaddingPx`, `cardTextPadding` / `cardTextPaddingPx` and `cardSummaryTone` (`'muted' | 'text'`, exported as `ProductCardSummaryTone`), under the names, labels and values of `blog.LatestPosts`' post card. `productListingLook()` writes them as `cmsc-pb-product-listing--*` classes and `--cmsc-product-*` custom properties on the listing's root (per breakpoint `-md` / `-lg` published, the previewed breakpoint's in the editor); the image stays inset in its frame. `CmsProductCardView` accepts `nameLook`, `moreIcon` and `moreWeight`. The read-more icon and fields move to a shared `card-more-icon` module used by both cards.

`cms.ContentSlider` gains `alignCaptions` (`boolean | ResponsiveProp<boolean>`), passed to `CarouselShell`, which adds `cmsc-pb-carousel--captions-sm|md|lg` for each breakpoint where it is on; in that breakpoint's range the stylesheet gives each `cms.CarouselImage` caption a two-line minimum height (`2lh`) and clamps longer text to two lines with an ellipsis.

Nothing is added to any `defaultProps`; every new prop unset renders the same markup as before.
