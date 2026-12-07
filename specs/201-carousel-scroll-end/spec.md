# Feature Specification: Carousel scroll end — the last slide at place N

**Feature Branch**: `feat/201-carousel-scroll-end`
**Created**: 2026-12-07
**Status**: Implemented
**Input**: Feedback from the same deployment as `specs/200-carousel-bleed-signup-required/`, after it
shipped (issue #2369).

## Rulings

- **R-1** Two track fields, as the deployment proposed: `scrollEnd` (`'edge'` | `'slot'`) and
  `scrollEndSlot` (1–8), both per breakpoint. Unset is `'edge'`, today's; `'slot'` without a place is
  place 1.
- **R-2** The end is a track length, not a clamp: CarouselShell sizes an empty space after the last
  slide (the slide list's `::after`) so the track's own end is the scroll position putting the last
  slide at place N. That position is the snap position of the slide N − 1 before the last, so the
  arrows, the dots, a swipe and a wheel all stop there with no jump, and the page count needs no
  change.
- **R-3** The empty space is a pseudo-element: no focus, not announced, not a slide. Nothing changes
  when the slides fit or when place N is past what a view shows (the last slide already stops at the
  edge sooner).
- **R-4** Only on a sliding carousel that stops at its ends: the fields are hidden, and ignored, with
  the loop on, under the fade effect and in the grid layout. The editor's canvas preview pages as
  before.

## User Scenarios & Testing

### User Story 1 — A gallery ends with the last photo at the second place (P1)

Given 24 images, **Bleed: on both sides**, 3.3 per view, **Scroll by: One slide**, no loop, and
**Scroll end: Last slide at place N** with place 2 from desktop:

1. At a 1440 px window, 22 clicks on "next" reach the end; the last photo then stands at the second
   place from the content edge, empty space after it, and the next arrow is disabled.
2. No move jumps; a touchpad or a finger stops at the same place.
3. On a phone and a tablet left at **the edge**, the carousel behaves as today.

## Requirements

- **FR-001** `scrollEnd` and `scrollEndSlot` on `ContentSliderProps` and `CarouselTrackOptions`, the
  `CAROUSEL_TRACK_FIELDS` and the three blocks' `responsiveFields`; labels EN/PL in mod-cms,
  mod-catalog and mod-blog.
- **FR-002** CarouselShell reads the breakpoint's value at each measure (768 / 1024 px) and sizes
  `--cmsc-carousel-end-space` on `.cmsc-pb-carousel__slides[data-end-space]` in place, so a re-measure
  keeps the scroll position.
- **FR-003** `withoutUnusedCarouselFields` hides both fields with the loop on or the fade effect, and
  the place unless `'slot'` is chosen at some breakpoint; the grid layout hides both.
- **FR-004** The CMS guide (EN/PL) describes **Scroll end**.
