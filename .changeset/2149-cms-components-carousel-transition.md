---
'@endora-commerce/cms-components': minor
---

**Carousels take a transition duration and easing.** `CarouselShell` accepts `transitionMs` (an integer, clamped to 200–2000) and `easing` (`'ease'`, the default; `'ease-in-out'`; `'linear'`, exported as the `CarouselEasing` type), and `CAROUSEL_TRACK_FIELDS` offers them as **Transition duration (ms)** and **Transition easing** on `cms.ContentSlider`, `catalog.ProductSlider` and `blog.LatestPosts` (hidden in the grid layout). `carouselShellOptions` passes them on only when set, and neither is in a block's `defaultProps`.

Unset, nothing changes: the slide effect keeps the browser's native `scrollTo({ behavior: 'smooth' })` and the fade its 400 ms ease. With a duration, the slide effect animates the track's `scrollLeft` in `requestAnimationFrame` with the chosen cubic-bezier, `scroll-snap-type` off on the track for the animation's duration and restored after, on an interruption and on unmount; a click during an animation restarts it from the current position, a pointer, wheel or touch on the track cancels it, and a loop's wrap-around jumps without animating. The fade reads `--pb-carousel-transition` and `--pb-carousel-easing` (the stylesheet falls back to `400ms` and `ease`). Autoplay's interval becomes at least the duration plus 1000 ms. Under `prefers-reduced-motion` nothing animates, as before.
