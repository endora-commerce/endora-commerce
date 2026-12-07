# Tasks: Carousel scroll end — the last slide at place N

- [x] T001 [US1] Test `packages/cms-components/src/components/carousel/carousel-scroll-end.test.tsx`:
  unset as today, place 2 and place 1, the 24-slide gallery's 22 clicks, a place past the view, slides
  that fit, per breakpoint, loop and fade ignored, no extra element; the fields offered, hidden with the
  loop, the fade and the grid, the place only once chosen.
- [x] T002 [US1] `component-types.ts` `CarouselScrollEnd` and the props; `carousel-parts.tsx` fields,
  hiding and options; `CarouselShell.tsx` `endSlotNow` and `fitEndSpace`; `cms-components.css` the
  `::after` space; `index.ts`, `ContentSlider.tsx`, `LatestPosts.tsx` wiring.
- [x] T003 Labels EN/PL (cms, catalog, blog); the CMS guide EN/PL with its pin; changesets.
- [x] T004 Checked in Chromium at 1440 / 1920 / 900 / 390 px: the last photo at the second place
  (1440: 463–854 px from a 56 px content edge) after 22 clicks, equal last steps, the wheel stopping at
  the same position; tablet and phone at the edge.
