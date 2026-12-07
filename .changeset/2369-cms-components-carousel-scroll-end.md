---
'@endora-commerce/cms-components': minor
---

**A carousel can stop scrolling with its last slide at a chosen place, leaving empty space after it.**

- New track fields on the Carousel, the product slider and the latest posts carousel, per breakpoint: `scrollEnd` (`'edge'`, the default and today's, or `'slot'`) and `scrollEndSlot` (1–8, unset 1). With `'slot'`, the scroll ends when the last slide stands at the N-th place from the track's start, the content edge under `bleed: 'both'`.
- `CarouselShell` sizes the empty space (`--cmsc-carousel-end-space` on `.cmsc-pb-carousel__slides[data-end-space]`, drawn by its `::after`) so the track's end is the snap position of that place. The arrows, the dots, the page count, the disabled next arrow, a swipe and a wheel all stop there with no jump. The space is not focusable, not announced and not a slide.
- Nothing changes when the slides fit or when the place is past what a view shows. The fields are hidden, and ignored, with the loop on, under the fade effect and in the grid layout. Unset, every carousel renders and scrolls as before.
