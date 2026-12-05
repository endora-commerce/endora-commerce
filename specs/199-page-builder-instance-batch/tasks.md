# Tasks: Carousel scroll step, sign-up form look, tab editing and columns in tabs

**Input**: [spec.md](spec.md), [plan.md](plan.md)
**Tests**: required (Principle III). Each test task is written and seen failing before its
implementation task.

## Phase 1: User Story 1 — Column in a tab (P1)

- [x] T001 [US1] Tests in `packages/cms-components/src/components/column-permissions.test.ts`:
  - a Row in a tab panel and a Row in an accordion panel allow duplicate, drag and insert;
  - Puck's `parent` is honoured;
  - a Column outside a Row allows none.
- [x] T002 [US1] `Column.tsx`: `parent` first, then a walk that also goes into array items.

## Phase 2: User Story 2 — Tab switcher (P1)

- [x] T003 [US2] Tests in `packages/page-builder-core/src/editor/editor-tabs-preview.test.ts`:
  the ui read/write, the labels, the panel resolution, the shown tab, and selection sync.
- [x] T004 [US2] `editor-tabs-preview.ts`, plus the exports in `editor.ts` and the
  `editor/tabs-preview` subpath.
- [x] T005 [US2] Tests in `packages/cms-components/src/components/tabs-editor-preview.test.tsx`:
  the canvas shows the previewed tab, clamped; the published page ignores it.
- [x] T006 [US2] `Tabs.tsx`: the `editorTab` prop in the editing render.
- [x] T007 [US2] Tests in `admin/test/modules/cms/tabs-action-bar.test.tsx`:
  - the label and the next and previous wrap;
  - only ui state changes, with no history;
  - a switch from inside a panel selects the Tabs block;
  - nothing shows with one tab.
- [x] T008 [US2] `TabsActionBarExtras.tsx`, wired in `PageBuilderActionBar.tsx`;
  `EditorTabsPreviewSync` mounted in `PuckActionGuard.tsx`.

## Phase 3: User Story 3 — Scroll by (P2)

- [x] T009 [US3] Tests in
  `packages/cms-components/src/components/carousel/carousel-scroll-by.test.tsx`:
  - view by default;
  - one slide gives 3 clicks to the end and 4 dots;
  - each breakpoint takes its own value;
  - the field is offered on the three carousels and hidden under fade and in the grid layout.
- [x] T010 [US3] `CarouselShell` `scrollBy`, `measureTrack(track, bySlide)`.
- [x] T011 [US3] The field in `CAROUSEL_TRACK_FIELDS`, `carouselShellOptions`, the grid and fade
  pruning, and the `responsiveFields` of ContentSlider, ProductSlider and LatestPosts.

## Phase 4: User Story 4 — Sign-up look (P2)

- [x] T012 [US4] Tests in `packages/cms-components/src/components/newsletter-signup-look.test.tsx`:
  - unset renders today's markup;
  - the labels, the topics and the notes are styled;
  - the italic and outline classes and their rules exist;
  - the conditional fields appear only where they apply.
- [x] T013 [US4] The props, fields and render in `NewsletterSignupForm.tsx`; CSS; the
  `responsiveFields`. The R23 test is narrowed to the removed button fields.

## Phase 5: Polish

- [x] T014 [P] Labels EN/PL in the `cms`, `catalog`, `blog` and `newsletter` bundles (FR-008).
- [x] T015 [P] Docs EN in `packages/modules/cms/docs/cms/index.md` and
  `packages/modules/newsletter/docs/newsletter.md`, plus the Polish pages and pins (FR-009).
- [x] T016 [P] Changesets `.changeset/2297-*.md`; `manifests:generate` (the page-builder-core README).
- [x] T017 Typecheck, lint and the tests of every touched member.
