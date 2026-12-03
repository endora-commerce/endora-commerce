---
description: "Task list for feature 195 — page builder styling gaps"
---

# Tasks: Page builder styling gaps

**Input**: `specs/195-page-builder-styling-gaps/` — spec.md, plan.md, research.md (R-01…R-13),
data-model.md, contracts/block-custom-css.md, contracts/blocks-and-brand.md, quickstart.md
**Tests**: required. Constitution III (TDD) is non-negotiable: every test task is written first
and must fail before the implementation task that follows it.
**Delivery**: one merge request (R-5). The signup button look (T045–T048) is rebased onto
`feat/194-newsletter-consents` and done last.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1 … US5 as in spec.md
- Paths are relative to the repository root (worktree `../wt-195-page-builder-styling-gaps`)

---

## Phase 1: Setup

- [X] T001 Add `postcss` (`^8.5.33`, the version already in the lockfile) to `dependencies` of `packages/page-builder-core/package.json`; add the export `"./block-css": { "types": "./dist/block-css.d.ts", "default": "./dist/block-css.js" }`; run `pnpm install --lockfile-only` and commit `pnpm-lock.yaml` with it
- [X] T002 [P] Confirm that no browser entry imports the new subpath: add a test to `packages/page-builder-core/src/index.test.ts` (create it if absent) asserting that the main barrel `src/index.ts` exports `scopeBlockCss` and `blockCssHash` but not `validateBlockCss` or `assertBlockCssInTrees`, and that the source of `src/index.ts` does not mention `block-css/validate` or `postcss`

  **Done as**: `src/block-css/barrel.test.ts` asserts the exports of the barrel and the subpath (the package has no Node types for a source-text check).
---

## Phase 2: Foundational (contracts every story reads)

**⚠️ No story starts before this phase is green.**

- [X] T003 [P] Test first, in `packages/contracts/src/page-builder-props.test.ts` (create or extend): `revealSettingSchema` accepts `effect: 'words-rise'` and still accepts `none` / `fade-up` / `words`
- [X] T004 [P] Test first, in `packages/contracts/src/cms-brand.test.ts`: `buttons.hoverStyle` accepts `shade` and `invert`, is optional (a brand without it parses unchanged), and refuses any other value
- [X] T005 [P] Test first, in `packages/contracts/src/errors.test.ts` (or the existing error-code test): `ERROR_CODES.PAGE_BUILDER_BLOCK_CSS_INVALID` exists and equals its key
  **Done as**: one file, `packages/contracts/src/page-builder-styling.test.ts`, covers T003–T005.
- [X] T006 Implement T003–T005: `words-rise` in `revealSettingSchema.effect` (`packages/contracts/src/page-builder-props.ts:251`); `hoverStyle: z.enum(['shade', 'invert']).optional()` in `buttons` (`packages/contracts/src/cms-brand.ts:119`); `PAGE_BUILDER_BLOCK_CSS_INVALID` in `packages/contracts/src/errors.ts` (beside `CMS_DUPLICATE_ANCHOR`, :837)
- [X] T007 Add the error sentence `errors.PAGE_BUILDER_BLOCK_CSS_INVALID` to `packages/modules/_i18n/i18n/en.json` and `pl.json`, filling `{reason}`, `{line}` and `{column}` (EN: "The custom CSS of a {blockType} block was not saved: {reason} at line {line}, column {column}."; PL: "Własny CSS bloku {blockType} nie został zapisany: {reason}, wiersz {line}, kolumna {column}."). Confirm the cms, blog and catalog admin screens resolve the shared bundle for this code. If one does not, add the key to that module's bundle instead and say so in the PR
  **Done as**: the code is declared by `_i18n` (T3 by D-122: three claimants — cms, blog, catalog), so its sentence lives in `_i18n` and `check:error-translations` P4 holds. The sentence takes `{blockType}`, `{line}`, `{column}`, `{construct}`; the guards always send a line and column.
- [X] T008 `pnpm --filter @endora-commerce/contracts run build` and `pnpm --filter @endora-commerce/contracts run test`

**Checkpoint**: contracts green; packages rebuilt.

---

## Phase 3: User Story 1 — Per-block custom CSS (P1) 🎯 MVP

**Goal**: a "Custom CSS" field on every block, confined to the block, validated on save and at
render; the hero media height property.
**Independent test**: quickstart §1.

### Tests first

- [X] T009 [P] [US1] `packages/page-builder-core/src/block-css/scope.test.ts`:
  - `blockCssHash` gives 8 lowercase hex digits, is stable across runs, and gives the same hash for the same text;
  - `scopeBlockCss` returns `{ hash, css }` with `css === '@scope ([data-pb-css="<hash>"]) { :scope { <text> } }'`;
  - it returns `null` for absent or whitespace-only text, for each refused token in contracts/block-custom-css.md §3 (`url(`, `image-set(`, `-webkit-image-set(`, `src(`, `expression(`, `behavior:`, `-moz-binding`, `@import`, `@font-face`, `@keyframes`, `@property`, `@namespace`, `@charset`, `@layer`, `@page`), and in any letter case;
  - it returns `null` for `<`, for `\`, for a text over 4,000 characters, for an unbalanced `}` (`} body { display:none } x {`) and for an unclosed `{`;
  - braces inside strings and comments do not count;
  - nested `& .x {}`, `@media (…) { --a: b }`, `@supports`, `@container` and `@scope` pass.
- [X] T010 [P] [US1] `packages/page-builder-core/src/block-css/validate.test.ts`: `validateBlockCss` returns `null` for the accepted examples of contracts/block-custom-css.md §1, and one `BlockCssRefusal` per `reason` — `syntax` with `line` and `column` (`a{color:red`), `scope-escape` (`} body {} x {`), `at-rule` (`@import "x";`, `@keyframes k {}`, `@layer a {}`), `resource` (`background:url(x)`, `image-set("x.png" 1x)`), `script` (`width:expression(1)`, `behavior:url(x)`, `-moz-binding:x`), `character` (`<`, `\`) and `length`. `assertBlockCssInTrees` throws an `HttpError` 422 `PAGE_BUILDER_BLOCK_CSS_INVALID`, with `details { blockType, reason, line, column }`, for a refused `customCss` nested at any depth (zones, slots, array-item slots) of any language tree, and passes a tree with none
  **Changed**: the library cannot import the platform's `HttpError`, so the subpath exports `findBlockCssRefusalInTrees` (returns the refusal with its `blockType`), and each module throws its own 422 in a `block-css-guard.ts` (cms `assertBlockCss`, blog and catalog `assertContentBlockCss`).
- [X] T011 [P] [US1] Extend `packages/page-builder-core/src/visibility/with-hide-on.test.tsx`:
  - a wrapped config has a `customCss` field placed on the `advanced` tab;
  - a block without `customCss` renders exactly the markup it renders today (snapshot);
  - with valid `customCss`, the wrapper carries `data-pb-css="<hash>"` and its first child is a `<style>` holding `scopeBlockCss(...).css`;
  - the same holds with `puck.isEditing`;
  - with a refused stored value, neither the attribute nor the `<style>` is rendered and the block still renders.
- [X] T012 [P] [US1] Extend `packages/page-builder-core/src/editor/field-tabs.test.ts` (create if absent): `fieldTabForName('customCss', …)` is `'advanced'`; a component has an advanced tab when it has the field
- [X] T013 [P] [US1] Backend guard tests, each beside its service — a save whose tree holds refused `customCss` fails with 422 `PAGE_BUILDER_BLOCK_CSS_INVALID` and writes nothing; the same save with valid CSS succeeds:
  - `packages/modules/cms/src/backend/services/cms-page-service.test.ts`
  - `packages/modules/cms/src/backend/services/cms-template-service.test.ts`
  - `packages/modules/cms/src/backend/services/cms-block-service.test.ts`
  - `packages/modules/blog/src/backend/services/blog-post-service.test.ts` (create and update)
  - `packages/modules/blog/src/backend/services/blog-category-service.test.ts`
  - `packages/modules/catalog/src/backend/services/product-content.service.test.ts`
  - `packages/modules/catalog/src/backend/commands/category.commands.test.ts`
  **Done as**: unit tests for the three guards (`packages/modules/{cms,blog,catalog}/src/backend/services/block-css-guard.test.ts`) plus `backend/test/contract/cms/block-css.contract.test.ts` (pages, blocks, templates over HTTP, green against the test database). The blog and catalog wiring is one call beside the existing linkable-asset guard in each write.
- [X] T014 [P] [US1] Extend `packages/cms-components/src/components/Hero.test.tsx` and add a style test (in the file that already asserts `cms-components.css` rules, e.g. `motion.test.tsx`, or a new `hero-media-cap.test.ts`): `.cmsc-pb-hero__media--above` reads `max-height: var(--cmsc-hero-media-max-h, none)`; the picture/video inside fills it with `object-fit: cover` and the focal point's `object-position`; media behind the content does not read the property
- [X] T015 [P] [US1] Style test: every `.cmsc-pb-hide-on[...][data-hide-*='1']` rule that hides (`cms-components.css:60-90`) declares `display: none !important`, so custom CSS cannot reveal a hidden block

### Implementation

- [X] T016 [US1] Implement `blockCssHash` (FNV-1a 32-bit, hex) and `scopeBlockCss` (lexer: strings, comments, brace depth, refused tokens case-insensitively, `<`, `\`, the 4,000-character cap) in `packages/page-builder-core/src/block-css/scope.ts`; export both from `packages/page-builder-core/src/index.ts` (T009 green)
- [X] T017 [US1] Implement `validateBlockCss` with postcss — parse `:scope{` + text + `\n}`, require one root rule, walk the at-rules (allow `media`, `supports`, `container`, `scope`), the declaration values and the properties, and map postcss `CssSyntaxError` to `syntax` with `line` and `column` — and `assertBlockCssInTrees(languages)`, which walks every node's `props.customCss` at any depth like `collectTreeAnchors` (`packages/modules/cms/src/backend/services/anchor-guard.ts:104`), in `packages/page-builder-core/src/block-css/validate.ts`; subpath entry `packages/page-builder-core/src/block-css.ts`; add the entry to the package build (T010 green)
- [X] T018 [US1] Add `customCss?: string` to `HideOnProps` (`packages/page-builder-core/src/types/hide-on.ts`); in `withHideOn` (`packages/page-builder-core/src/visibility/with-hide-on.tsx`) add a stable `customCss` textarea field ("Custom CSS", monospace, a 4,000-character counter, and a one-line notice when `scopeBlockCss` returns `null` for a non-empty value: "This CSS will not be applied — saving will say why"), registered with `withSharedFieldLabel` so it is translated once; render `data-pb-css` and the leading `<style>` in `HideOnBlock` only when `scopeBlockCss` returns a value (T011 green)
- [X] T019 [US1] Add the `advanced` settings tab: `fieldTabForName` (`packages/page-builder-core/src/editor/field-tabs.ts`), `SettingsTab` (`settings-tab-store.ts`), the tab bar and its label in the editor sidebar (find the component that renders the `general` / `responsive` / `items` / `data` tabs in `packages/page-builder-core/src/editor/` or `packages/page-builder-admin/`); keep `orderFields` in `enhance-component-config.ts` putting `customCss` last (T012 green)
  **Note**: `orderFields` (`enhance-component-config.ts`) keeps `customCss` last; the tab labels stay hard-coded English like the existing four.
- [X] T020 [US1] Translations for the field, the notice and the tab: the shared `pageBuilder.sharedFields.customCss.*` keys and the tab label in `packages/modules/_i18n/i18n/en.json` and `pl.json` (PL: "Własny CSS", "Ten CSS nie zostanie zastosowany — przy zapisie zobaczysz dlaczego", tab "Zaawansowane")
- [X] T021 [US1] Call `assertBlockCssInTrees` (imported from `@endora-commerce/page-builder-core/block-css`) before each write:
  - beside `assertAnchors` in `cms-page-service.ts:945`, `cms-template-service.ts:320` and `cms-block-service.ts:329`, and in the create paths of the same services if they accept content;
  - beside `assertLinkableContentAssets` in `blog-post-service.ts:165` and `:386` and in `blog-category-service.ts:321`;
  - beside `requireLinkableContentAssets` in `catalog/src/backend/services/product-content.service.ts:193` and `catalog/src/backend/commands/category.commands.ts:293`.

  Each of the three modules imports the subpath; no module imports another (T013 green)
  **Note**: catalog gained `@endora-commerce/page-builder-core` in its peer and dev dependencies.
- [X] T022 [US1] In `packages/cms-components/styles/cms-components.css`: the hero media cap (`.cmsc-pb-hero__media--above` around :2179, and the picture/video rules beside it — `max-height: var(--cmsc-hero-media-max-h, none)`, the frame keeps its width, the media `height: 100%`, `object-fit: cover`, `object-position` from the focal point) and `!important` on the hiding hide-on rules (:60-90) (T014, T015 green)
- [X] T023 [US1] Grep `backend/test/**`, `admin/test/**` and `storefront/**` for snapshots or exact-markup assertions of `.cmsc-pb-hide-on`; update only those that change because of `customCss` (none should for a block without it)

**Checkpoint**: quickstart §1 passes in a browser; `pnpm --filter @endora-commerce/page-builder-core run test`, cms/blog/catalog service tests green.

---

## Phase 4: User Story 2 — Entrance reveal that plays (P1)

**Goal**: the on-load reveal, hero targets, per-text observation, stagger restart, `words-rise`.
**Independent test**: quickstart §2.

### Tests first

- [X] T024 [P] [US2] Rewrite the "already on screen" case in `packages/cms-components/src/hooks/use-reveal.test.tsx` (:175):
  - on screen at mount → the hook writes no `pending`, and the element keeps its `data-cmsc-reveal-el`;
  - off screen → `pending`, then `done` on intersection (unchanged);
  - reduced motion, `desktopOnly` below 1024 px and `disabled` → no attribute (unchanged);
  - two elements are watched independently.
  **Done as**: the hook's behaviour is unchanged (an element on screen at mount is still left alone); the new `revealElementAttrs(reveal, live, kind)` in `use-reveal.ts` turns the first-paint CSS animation on, and its tests are in `use-reveal.test.tsx`. The hero/statement/section render and stylesheet tests are in `motion.test.tsx`; `SectionBlock.test.tsx` was updated for the new attribute.
- [X] T025 [P] [US2] Extend `packages/cms-components/src/components/motion.test.tsx`: the `@keyframes` entrances (`fade-up`, `words`, `words-rise`) are applied to `[data-cmsc-reveal-el]` only inside `@media (prefers-reduced-motion: no-preference)`; the desktop-only variant also inside `(min-width: 1024px)`; `animation-fill-mode: both`; `[data-cmsc-reveal='pending']` cancels the animation and holds the hidden state; `words-rise` makes `.cmsc-w` `inline-block` with 800 ms ease-out, 20 px, a 30 ms stagger and a 1,600 ms cap
- [X] T026 [P] [US2] Extend `packages/cms-components/src/components/Hero.test.tsx`:
  - `revealTargets: 'body'` → only the body carries `data-cmsc-reveal-el` and the word spans, while the statement and title carry neither;
  - unset → statement and body both;
  - the body's first `.cmsc-w` has `--i: 0` even with a statement;
  - the editing render (`tier !== null`) emits no reveal attribute;
  - `words-rise` splits words like `words`;
  - the `revealTargets` field is resolved only when `reveal.effect` is not `none`.
- [X] T027 [P] [US2] Extend `packages/cms-components/src/components/Statement.test.tsx`: `words-rise` splits heading and body with one continuous `--i` (the body starts at the heading's word count, as today), and the root carries the reveal

### Implementation

- [X] T028 [US2] `packages/cms-components/src/hooks/use-reveal.ts`: drop the early return for on-screen elements (:110) in favour of "leave the CSS animation playing"; keep the shared observer; update the doc comment to research R-07 (T024 green)
- [X] T029 [US2] `packages/cms-components/styles/cms-components.css` motion block (:5011-5050): `@keyframes cmsc-reveal-fade-up`, `cmsc-reveal-word`, `cmsc-reveal-word-rise` on `[data-cmsc-reveal-el]` per the reveal timing table in contracts/blocks-and-brand.md; `pending` / `done` rules adjusted so `pending` sets `animation: none` and `done` plays the transition as today (T025 green)
- [X] T030 [US2] `packages/cms-components/src/fields/section-block-fields.ts:161` `revealField`: add the option `{ label: 'Words rise', value: 'words-rise' }`; in the section reveal (`packages/page-builder-core/src/fields/section-field.tsx`), a stored `words-rise` renders as `fade-up`
  **Done as**: a section renders a stored `words`/`words-rise` as `fade-up` through `revealElementAttrs(…, 'section')`; `section-field.tsx` needed no change.
- [X] T031 [US2] `packages/cms-components/src/components/Hero.tsx`:
  - the `revealTargets` radio, shown via `resolveFields` only when an effect is set (around :1340, and in the look-key guards near :1456);
  - separate refs for the statement and the body, each passed to its own `useReveal`, and `contentRef` no longer passed (:906-909);
  - `data-cmsc-reveal-el={effect}` on each chosen target in a live render;
  - the body's `wordStart` set to `0` (:988);
  - `words-rise` treated as `words` for splitting.

  (T026 green)
- [X] T032 [US2] `packages/cms-components/src/components/Statement.tsx` (:77-133): `data-cmsc-reveal-el` on the root in a live render; `words-rise` splits like `words`, keeping the continuous `wordStart` (T027 green)
- [X] T033 [US2] Prop types in `packages/cms-components/src/schema/component-types.ts` (`revealTargets`) and the i18n labels in `packages/modules/cms/i18n/en.json` and `pl.json`: `blocks.hero.fields.revealTargets.*`, and `words-rise` for both blocks' reveal effect options (wherever `fade-up` / `words` are translated)

**Checkpoint**: quickstart §2 passes; `pnpm --filter @endora-commerce/cms-components run test` green.

---

## Phase 5: User Story 3 — Social circles (P2)

**Goal**: the `circles` layout, `circleColor`, a brand hover and focus, and the icon colour as a custom property.
**Independent test**: quickstart §3.

- [X] T034 [P] [US3] Test first, in a new `packages/cms-components/src/components/Social.test.tsx`:
  - in every layout the SVG has no inline `color` or `style.color`, and the link carries `--cmsc-social-icon-c` (the block colour, or the network colour with `useBrandColors`);
  - `layout: 'circles'` renders icons only, with each link keeping its accessible name (visually hidden label) and carrying `--cmsc-social-circle-c` from `circleColor`;
  - `circleColor` is resolved only for `circles`;
  - the markup of the four existing layouts is unchanged apart from where the colour lives (snapshot).
- [X] T035 [P] [US3] Style test (beside `motion.test.tsx`, or a new `social-circles.test.ts` that reads the stylesheet): `.cmsc-pb-social__icon { color: var(--cmsc-social-icon-c, currentColor) }`; `.cmsc-pb-social--circles .cmsc-pb-social__link`:
  - is a circle of `round(size × 2.2)` px;
  - has the background `var(--cmsc-social-circle-c, var(--cmsb-n-100, #f1f5f9))`;
  - under `:hover` and `:focus-visible`, has the background `--cmsb-color-primary` and the icon `--cmsb-color-on-primary`;
  - keeps a visible focus outline.
- [X] T036 [US3] `packages/cms-components/src/components/Social.tsx`:
  - the `circles` option (:154-162);
  - `circleColor: createColorField({ label: 'Circle color' })`, gated in `resolveFields` (:205);
  - the icon colour written as `--cmsc-social-icon-c` on the link instead of `iconColorProps` on the icon (:92), and the `--cmsc-social-circle-c` custom property;
  - a CSS variable for the circle size derived from `size`.

  (T034 green)
  **Changed**: the link carries the own colour as `--cmsc-social-icon-base` (inline), and the icon reads `var(--cmsc-social-icon-c, var(--cmsc-social-icon-base, currentColor))`. An inline `--cmsc-social-icon-c` would beat every rule, including the circles' own hover, so the documented property is left for rules to set.
- [X] T037 [US3] `packages/cms-components/styles/cms-components.css` social rules (:1830-1858): the icon rule and the circles layout per T035 (T035 green)
- [X] T038 [US3] Prop types (`component-types.ts`) and i18n `blocks.social.fields.layout.options.circles`, `blocks.social.fields.circleColor.label` in `packages/modules/cms/i18n/en.json` and `pl.json` ("Icons in circles" / "Ikony w kółkach", "Circle color" / "Kolor koła")

---

## Phase 6: User Story 4 — Signup button look and brand hover style (P2)

**Goal**: the brand `hoverStyle`, disabled buttons that ignore hover, and `buttonLook` on `newsletter.Signup`.
**Independent test**: quickstart §4.

### Brand hover and disabled buttons (no dependency on 194)

- [X] T039 [P] [US4] Test first, in `packages/cms-components/src/brand/brand-css.test.ts`: `hoverStyle: 'invert'` writes exactly one hover rule for solid page-builder buttons (fill = background, label and border = the button colour, `:not(:disabled):not([aria-busy='true'])`); `shade` and absent write nothing new
- [X] T040 [P] [US4] Test first, in `packages/contracts/src/cms-brand.test.ts`: `assessBrandContrast` adds `primary` and `secondary` against the default scheme background at 4.5:1 only under `invert`
- [X] T041 [P] [US4] Test first, in `packages/cms-components/src/components/ButtonView.test.tsx` plus a style assertion: a solid `ButtonView` exposes a stable hook the invert rule targets (a `data-fill` attribute, or the existing `cmsc-btn--<style>-solid` class), and `.cmsc-btn:disabled, .cmsc-btn[aria-busy='true']` keep their resting colours on hover
  **Done as**: `ButtonView` needed no change — the four `cmsc-btn--<style>-solid` classes (and their `--md-` / `--lg-` twins) are the hook. Invert applies to primary and secondary solid buttons only: a light or dark button inverted would put its label on a background of its own tone. The label and border take the button's hover colour (`--cmsc-btn-c` on hover), so the contrast findings check `primaryHover` / `secondaryHover` against every scheme background.
- [X] T042 [US4] Implement:
  - the rule in `brandTokensToCss` (`packages/cms-components/src/brand/brand-css.ts`, beside the `buttons` keys :356-362);
  - the invert pairs in `assessBrandContrast` (`packages/contracts/src/cms-brand.ts:283`);
  - the selector hook in `ButtonView.tsx` (:26-31, only if the classes do not suffice);
  - the disabled rule in `cms-components.css` after `.cmsc-btn:hover` (:4376).

  (T039–T041 green)
- [X] T043 [US4] Admin: a "Hover" select (shade / invert) in the Buttons section of `packages/modules/cms/src/admin/pages/BrandPage.tsx` (:541-601), and `brand.buttons.hoverStyle.*` in `packages/modules/cms/i18n/en.json` and `pl.json` ("Hover" / "Najechanie", "Darker shade" / "Ciemniejszy odcień", "Invert" / "Odwrócenie"); extend the BrandPage admin test if it covers the Buttons section
- [X] T044 [US4] Check that the brand preview (`packages/modules/cms/src/admin/components/BrandPreview.tsx:107`) shows the invert hover

### Signup button look (after rebasing onto `feat/194-newsletter-consents`)

- [X] T045 [US4] Rebase this branch onto `origin/master` once 194 is merged, or stop here and report that 194 is not merged yet. Do not branch off the unmerged 194
  **Done as (owner, 2026-12-03)**: instead of waiting for 194 to merge, `feat/195-page-builder-styling-gaps` was re-based on the tip of `feat/194-newsletter-consents` (fb9939228): the 195 work was carried over as one 3-way-applied patch, three conflicts resolved (`AGENTS.md`, `.specify/feature.json`, the built `dist/cms-components.css`). The branch therefore holds 194's two commits and lacks the 9 `origin/master` commits 194 is behind; merge `origin/master` once 194 lands.
- [X] T046 [P] [US4] Test first, in `packages/cms-components/src/components/NewsletterSignupForm.test.tsx` and `newsletter-signup-layout.test.tsx`: no `buttonLook` → the existing snapshot is unchanged; with `{ style: 'secondary', fill: 'outline', size: 'large' }` the button carries `cmsc-btn cmsc-btn--secondary-outline cmsc-btn--large` beside `cmsc-pb-signup__button`, in `buttonPlacement` `beside` and `inside`, with and without `buttonIcon`; while submitting it is `disabled`
- [X] T047 [US4] `packages/cms-components/src/components/NewsletterSignupForm.tsx`:
  - a `buttonLook` object field with `BUTTON_SPEC_OBJECT_FIELDS.style`, `.fill` and `.size` (`Button.tsx:189`), as in `forms/Form.tsx:47`, added to `SIGNUP_FIELDS` (:549) next to `buttonPlacement`;
  - the classes on the button (:312-320) only when it is set;
  - CSS in `cms-components.css` (:7229-7340) so the look's colours and height apply in both placements, with the inside placement keeping its position.

  (T046 green)
  **Done**: `buttonLookClasses()` exported from `ButtonView`; `cmsc-pb-signup__button--look` takes the button variables, the inside placement keeps 36 px; newsletter docs (en + pl, pinned) and the `195-newsletter-signup-button-look` changeset.
- [X] T048 [US4] Prop types (`component-types.ts`) and i18n `blocks.signup.fields.buttonLook.*` in `packages/modules/newsletter/i18n/en.json` and `pl.json`, reusing the option labels `forms.Form` uses; check that `withAdminNewsletterSignupFields` (`packages/modules/cms/src/admin/components/NewsletterSignupFields.tsx:36`) passes the new field through

---

## Phase 7: User Story 5 — Read-more label colour (P3)

**Goal**: `moreLabelColor` on `cms.CarouselImage`.
**Independent test**: quickstart §5.

- [X] T049 [P] [US5] Test first, in `packages/cms-components/src/components/CarouselImage.test.tsx`: `moreLabelColor` sets the label's colour (and so its icon's) and wins over `captionStyle.color`; absent → the caption colour (today); the field resolves only when `moreLabel` is non-empty
- [X] T050 [US5] `packages/cms-components/src/components/CarouselImage.tsx`: `moreLabelColor: createColorField({ label: 'Read-more label color' })` after `moreLabelIcon` (:349); add it to `MORE_LOOK_KEYS` (:355); colour = `resolveColorValue(props.moreLabelColor) ?? resolveColorValue(props.captionStyle?.color)` (:201); update the R23 comment (:195) to cite T436's "accents stay" (T049 green)
- [X] T051 [US5] Prop type (`component-types.ts:638-647`) and i18n `blocks.carouselImage.fields.moreLabelColor.label` in `packages/modules/cms/i18n/en.json` and `pl.json` ("Read-more label color" / "Kolor etykiety „Więcej”")

---

## Phase 8: Polish & cross-cutting

- [X] T052 [P] Docs (English sources):
  - `packages/modules/cms/docs/cms/index.md`: the Custom CSS field for editors, with the hero height example, and the new block options (hero reveal targets and words rise, social circles, read-more colour);
  - `packages/modules/cms/docs/cms/extending-page-builder.md`: the block-author contract — `withHideOn` adds the field, the supported custom properties, and the internal class names that may change (contracts/block-custom-css.md §4–§6);
  - `packages/modules/cms/docs/cms/brand.md`: hover style;
  - `packages/modules/newsletter/docs/newsletter.md`: button look.

  Read `specs/conventions/module-documentation.md` first
  **Done**: cms `index.md` (new *Custom CSS* and *Social links in circles and the read-more colour* sections, *Motion* updated), `extending-page-builder.md` (*Per-block custom CSS*, Social layouts), `brand.md` (hover). The newsletter page waits for T047.
- [X] T053 [P] Polish docs: the same changes in `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/cms/{index,extending-page-builder,brand}.md` and `.../modules/newsletter.md`, and regenerate `docs/translation-cache/pl/` per `docs/docs/contributing/documentation-i18n.md`
  **Done**: the three Polish pages, with the new headings' English ids; pinned; `check:docs-translations` 0 findings.
- [X] T054 [P] Changesets under `.changeset/`, per `specs/conventions/release-intent.md`:
  - minor: `@endora-commerce/contracts`, `@endora-commerce/page-builder-core`, `@endora-commerce/cms-components`;
  - patch: the `cms`, `blog`, `catalog` and `newsletter` modules and `_i18n`;
  - the `cms-components` body says in one line that a reveal set on a block above the fold now plays on load;
  - no counterparty named anywhere (`specs/conventions/commercial-data.md`).
- [X] T055 Admin i18n parity: `admin/test/modules/cms/page-builder-field-i18n.test.ts` and `backend/test/unit/_i18n/registered-bundles-shape.test.ts` green
- [X] T056 Accessibility pass on the new states with the `ux-laws` skill: the circle and focus contrast, the invert hover contrast, and the custom CSS field's label and error notice (SC-006)
  **Done as** a manual pass: circles are 48 px targets with the existing 2 px focus outline; the icon keeps its colour on the light circle and turns on-primary on primary under hover and focus (the brand contrast check covers on-primary/primary); the invert hover adds its own contrast findings; the custom CSS textarea is labelled and its not-applied notice is a `role="status"` line.
- [X] T057 Full verification:
  - `pnpm run build:packages`, `pnpm -r run typecheck`, `pnpm -r run lint`;
  - `pnpm --filter backend run test:unit:fast`;
  - `pnpm --filter '!backend' run test`;
  - `pnpm run check:naming && pnpm run check:language`, and any `check-*` that reports (`specs/conventions/check-inventory.md`); leave recorded read sizes inside their band (`specs/conventions/check-estate.md`);
  - grep `backend/test/**` for every path this feature changed;
  - report failures with their output.
  **Result 2026-12-03**: build, `pnpm -r typecheck`, `pnpm -r lint`, `test:unit:fast` (0 failures), `check:naming`, `check:language`, `check:error-translations`, `check:text-budget`, `check:docs-translations`, `check:release-intent`, `check:block-names`, `check:block-renderers`, `check:module-boundary` and the cms block-CSS and anchors contract tests: green. `pnpm --filter '!backend' --no-bail run test`: everything green except `cli` (`install-wizard-tty`, `new-storefront` blocks:generate) and `platform` (`overlay-schema`), which fail identically on the unchanged main checkout (local environment), and one `platform` middleware timing test that passed on rerun. Fixed on the way: the new error code's minted-ledger and T3 annotation entries (`backend/test/fixtures/error-code-routing/reference-ledgers.ts`), the regenerated catalog and page-builder-core READMEs (`manifests:generate`), a hint over its 80-character budget, and the R23 read-more tests (deliberately changed).
- [X] T058 Walk quickstart.md §1–§5 on the local stack (storefront :3000, admin :3002) and note the results in the PR description
  **Done 2026-12-03**: a page `test-195` built from every story was published on the local stack run from this worktree; the owner checked it and accepted it. The live backend refused `url(` in a hero's custom CSS with 422, as specified.

---

## Dependencies & order

- **Phase 1 → Phase 2 → stories.** Every story needs the rebuilt contracts (T008).
- **US1** needs T001 (postcss) and is the MVP. **US2**, **US3**, **US5** and the brand half of
  **US4** (T039–T044) depend only on Phase 2 and can run in parallel with US1 and with each
  other. They touch different blocks, but all of them edit `cms-components.css` and `component-types.ts`,
  so serialise the edits to those two files or merge them carefully.
- **T045–T048** (signup) come after every other implementation task and after 194 has merged.
- **Phase 8** last.

## Parallel examples

- After T008: T009, T010, T011, T012, T013, T014, T015 (US1 tests), T024–T027 (US2 tests), T034
  (US3), T039–T041 (US4 brand) and T049 (US5) are all independent test files.
- After their tests: T016 ∥ T017 (different files); T036 ∥ T050 ∥ T042 (different source files,
  with the shared-file caveat above).

## Implementation strategy

1. MVP = Phase 1, Phase 2 and US1. That alone unblocks the deployment's hero height (quickstart §1).
2. Then US2, the defect fix.
3. Then US3, US5 and the brand half of US4.
4. Then, after 194, the signup half of US4.
5. Phase 8, then one merge request. No commit until the owner has reviewed the diff.

---

## Review of #2176 (2026-12-03)

- [X] R1 `image(`, `element(` and `-moz-element(` refused (`BLOCK_CSS_RESOURCE_FUNCTIONS`, save and render), with a test each.
- [X] R2 Owner ruling: `position: fixed` refused (`reason: overlay`, save and render); an absolutely positioned element placed over neighbouring blocks is an accepted risk under R-3, recorded in `spec.md` Assumptions and in the cms editor docs' *Custom CSS* section (EN, PL).
- [X] R3 `docs/docs/upgrading-an-instance/0.114.0.md` (and PL): *Page builder: reveals play on load, and Hide on wins*.
- [X] Nit: the save path runs the render's lexical check after its parse (`blockCssLexicalProblem`), so a newline inside a string or `--a: (}{)` is refused instead of stored and dropped.
- [X] Nit: nested `@scope` containment checked in Chromium 156 (a page with `& + *`, `& ~ p`, a nested `@scope (body)`, `@scope (.inner)` and `:root p` inside a block's rule): only `@scope (.inner)` styled anything, inside the block. Not added as an automated test — the storefront's Playwright suites need a running stack.
- [X] `origin/master` merged in (the branch was 9 commits behind through #2164) before editing the 0.114.0 note.
