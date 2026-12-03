# Implementation Plan: Page builder styling gaps

**Branch**: `feat/195-page-builder-styling-gaps` | **Date**: 2026-12-03 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `specs/195-page-builder-styling-gaps/spec.md`

## Summary

Five gaps a deployment hit while reproducing a marketing site, delivered in **one merge request**
(R-5):

1. **Per-block custom CSS (P1).** A `customCss` field on every block, added once in `withHideOn`.
   It is confined to the block by CSS `@scope` around a `:scope { }` rule, keyed by a hash of the
   text, so a snippet pasted into another block works unchanged. It is validated by postcss on
   every content save (cms, blog, catalog), and by a dependency-free lexer at render. The hero's
   media height cap is a documented custom property, `--cmsc-hero-media-max-h`, that this CSS sets.
2. **Reveal fix (P1).** An element on screen at load plays a CSS animation from the first paint.
   Hero texts are observed separately, chosen by `revealTargets`, and each restarts its word
   stagger. A new `words-rise` effect is added to the hero and statement blocks.
3. **Social circles (P2).** A `circles` layout and a `circleColor` field, with a brand hover. The
   icon colour moves to a custom property in every layout.
4. **Signup button look + brand hover style (P2).** `buttonLook` on `newsletter.Signup` as on
   `forms.Form`, and `brand.buttons.hoverStyle: shade | invert`. Disabled buttons do not react to
   hover.
5. **Read-more label colour (P3).** `moreLabelColor` on `cms.CarouselImage`, an accent like
   `eyebrowColor`.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js ≥ 22.17, React 19.
**Primary Dependencies**: Puck, Zod, Fastify, Next.js 15 — one new runtime dependency: `postcss` in `@endora-commerce/page-builder-core`, backend-only subpath, see Complexity Tracking
(postcss 8.5.x is already in the lockfile through `storefront`; it is imported only from
`@endora-commerce/page-builder-core/block-css`, which no browser bundle imports.)
**Storage**: no schema change. New optional keys in stored block props (JSON content envelopes)
and in the brand tokens row (data-model.md).
**Testing**: Vitest + Testing Library (`cms-components`, `page-builder-core`, admin), backend unit
tests for the save guards, contracts tests for the schemas, the admin i18n parity tests.
**Target Platform**: current Chrome, Edge, Safari and Firefox, all of which support native CSS
nesting and `@scope`. Older engines ignore custom CSS and keep the rest.
**Project Type**: web — pnpm monorepo (libraries, modules, admin SPA, Next.js storefront).
**Performance Goals**: no added request. A block without custom CSS renders identical markup. The
render-time lexer is O(n) over at most 4,000 characters. postcss never reaches a browser bundle.
**Constraints**: no hydration mismatch (the hash is a pure function of the text); no hidden content
without JavaScript; no animation in the editor canvas; WCAG 2.2 AA for the new states.
**Scale/Scope**: about 55 block types gain the field. Six content write paths gain a guard (cms
page, template and block; blog post and category; catalog content). Five blocks and one brand key
change.

## Constitution Check

*GATE: passed before Phase 0, re-checked after Phase 1.*

| Principle | Verdict | Note |
| --- | --- | --- |
| I. Modular architecture (NN) | ✅ | The CSS validator is a pure function in the shared library `page-builder-core`, which cms, blog and catalog already depend on. No module imports another's internals; no new lifecycle edge (research R-04). |
| II. API-first | ✅ | Schemas first: `revealSettingSchema.effect` + `words-rise`, `cmsBrandTokensSchema.buttons.hoverStyle`, the error code `PAGE_BUILDER_BLOCK_CSS_INVALID` in `packages/contracts`. All additive and optional, so nothing breaks. |
| III. TDD (NN) | ✅ | Each FR maps to a failing test written first (traceability below). |
| IV. YAGNI & minimal dependencies | ⚠️ justified | One new runtime dependency (`postcss`). The owner required a real parser (R-3). See Complexity Tracking. |
| V. TypeScript everywhere | ✅ | |
| VI. Naming (NN) | ✅ | camelCase props (`customCss`, `revealTargets`, `circleColor`, `moreLabelColor`, `buttonLook`, `hoverStyle`), kebab-case values; `check:naming` runs. |
| VII. SEO & performance | ✅ with accepted cost | Pages stay SSR. The on-load reveal delays the largest contentful paint of a revealed text element by up to its animation; the owner accepted this (R-1). It applies only to blocks whose editor turned the reveal on. |
| VIII. English only (NN) | ✅ | Code and docs in English; Polish only in i18n bundles and `docs/i18n/pl`. |
| IX. UI reuse | ✅ | `ButtonView` classes for the signup, `createColorField`, `BUTTON_SPEC_OBJECT_FIELDS`, the existing settings tabs. |
| X. Queue consumers | n/a | |
| XI. Multi-tenant isolation (NN) | ✅ | No entity and no query change. |
| XII. Channel scoping (NN) | ✅ | Content reads are unchanged. |
| XIII. Command Bus (NN) | ✅ | The guards run inside the existing write paths, before the write, so a refused save writes and audits nothing. |
| XIV. Entity-agnostic extensibility | n/a | |
| XV. Untouched core & overlay | ✅ | It strengthens XV: a deployment's look moves into content (custom CSS) instead of a core edit or an `!important` stylesheet. |
| XVI. Command palette | n/a | No new admin screen. |
| XVII. Operator-toggleable modules (NN) | ✅ | Each guard lives in its own module's write path, so a module that is off runs none of them. Rendering needs nothing from any module. |

**Disclosure gate** (`specs/conventions/commercial-data.md`): no counterparty is named in any
artefact of this feature, and must not be in the changesets or the commit messages.

## Project Structure

### Documentation (this feature)

```text
specs/195-page-builder-styling-gaps/
├── spec.md
├── plan.md
├── research.md          # R-01 … R-13
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── block-custom-css.md
│   └── blocks-and-brand.md
├── checklists/requirements.md
└── tasks.md             # /speckit.tasks
```

### Source code touched

```text
packages/contracts/src/
├── page-builder-props.ts            # revealSettingSchema.effect + 'words-rise'
├── cms-brand.ts                     # buttons.hoverStyle; assessBrandContrast invert pairs
└── (error codes)                    # PAGE_BUILDER_BLOCK_CSS_INVALID

packages/page-builder-core/
├── package.json                     # + postcss; exports './block-css'
└── src/
    ├── block-css/scope.ts           # blockCssHash, scopeBlockCss (lexer)  — main barrel
    ├── block-css/validate.ts        # validateBlockCss, assertBlockCssInTrees (postcss) — subpath
    ├── block-css.ts                 # subpath entry
    ├── types/hide-on.ts             # customCss on HideOnProps
    ├── visibility/with-hide-on.tsx  # field + scoped <style> + data-pb-css
    └── editor/field-tabs.ts         # 'advanced' tab

packages/cms-components/
├── src/hooks/use-reveal.ts          # on-screen → CSS animation; off-screen → pending/done
├── src/components/Hero.tsx          # revealTargets, per-text refs, wordStart 0, media max-h
├── src/components/Statement.tsx     # words-rise
├── src/fields/section-block-fields.ts  # revealField + 'words-rise'
├── src/components/Social.tsx        # circles, circleColor, icon colour via custom property
├── src/components/CarouselImage.tsx # moreLabelColor
├── src/components/NewsletterSignupForm.tsx  # buttonLook (after rebase onto 194)
├── src/components/ButtonView.tsx    # hook for the solid-hover selector, if needed (R-10)
├── src/brand/brand-css.ts           # hoverStyle: invert rule
├── src/schema/component-types.ts    # prop types
└── styles/cms-components.css        # keyframes, words-rise, hide-on !important, hero cap,
                                     # social circles, .cmsc-btn:disabled, signup + look

packages/modules/cms/
├── src/backend/services/cms-{page,template,block}-service.ts  # assertBlockCssInTrees
├── src/admin/pages/BrandPage.tsx    # Hover select
├── i18n/{en,pl}.json                # every new label and the error sentence
└── docs/cms/{index,extending-page-builder,brand}.md

packages/modules/blog/src/backend/services/blog-{post,category}-service.ts   # guard
packages/modules/catalog/src/backend/commands/product-content-commands.ts     # guard (+ category content write)
packages/modules/newsletter/i18n/{en,pl}.json                                 # buttonLook labels
packages/modules/newsletter/docs/newsletter.md

docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/{cms/*,newsletter}.md
docs/translation-cache/pl/…                                                   # regenerated
.changeset/195-*.md
```

**Structure decision**: no new package and no new module. The render-side and save-side halves of
the CSS feature share one library, `page-builder-core`, split across its main barrel and a
backend-only subpath.

## Requirement → test traceability

| FR | Test (written first) |
| --- | --- |
| FR-001, 007, 008, 010 | `page-builder-core/src/visibility/with-hide-on.test.tsx`: the field is present on a wrapped config; no `customCss` → identical markup snapshot; with it → `data-pb-css` + `<style>`; the same in an editing render |
| FR-002, 003, 004 | `page-builder-core/src/block-css/scope.test.ts`: wrapper shape, hash stability, the same text → the same hash; nested rules and at-rules pass |
| FR-005 | `page-builder-core/src/block-css/validate.test.ts`: one case per `reason`, with line and column for `syntax` |
| FR-006 | `scope.test.ts`: every refused construct, the unbalanced `}` and a forged stored value → `null`; `with-hide-on.test.tsx`: a block still renders |
| FR-005, 009 | backend unit tests beside each service: a save with refused CSS → 422 `PAGE_BUILDER_BLOCK_CSS_INVALID`, nothing written |
| FR-011 | `Hero.test.tsx`: the media frame reads `--cmsc-hero-media-max-h`; `cms-components.css` cover + focal rules (style test) |
| FR-012 | docs pages present in en + pl (docs build) |
| FR-013–015 | `use-reveal.test.tsx`: on screen → no `pending`, the element keeps `data-cmsc-reveal-el`; off screen → `pending` → `done`; reduced motion, desktop-only and editing → no attribute; `motion.test.tsx`: the keyframes sit inside the media queries |
| FR-016–018 | `Hero.test.tsx`: `revealTargets` body → only the body carries reveal attributes; two observers; body `--i` starts at 0; `Statement.test.tsx`: continuous stagger |
| FR-019 | `Hero.test.tsx`, `Statement.test.tsx`: `words-rise` splits words and sets the rise marker; contracts schema test |
| FR-020–024 | `Social.test.tsx` (new or extended): `circles` markup, accessible names, `circleColor` property, no inline `color` on the SVG in any layout, existing layouts' snapshots unchanged |
| FR-025, 026 | `NewsletterSignupForm.test.tsx`: no `buttonLook` → snapshot unchanged; with it → `cmsc-btn` classes in both placements, with an icon |
| FR-027, 028, 030 | `cms-brand.test.ts`: `hoverStyle` parses, absent → shade, invert contrast findings; `brand-css.test.ts`: invert writes the rule, shade writes nothing |
| FR-029 | style test: `.cmsc-btn:disabled` rule present; `ButtonView.test.tsx` busy state |
| FR-031 | `CarouselImage.test.tsx`: `moreLabelColor` wins over the caption colour; absent → caption colour |
| FR-032 | the unchanged snapshot suites (SC-001) |
| FR-033 | `admin/test/modules/cms/page-builder-field-i18n.test.ts`, `registered-bundles-shape.test.ts` |

## Delivery order inside the one merge request

1. Contracts: the reveal effect, `hoverStyle`, the error code.
2. Custom CSS: `scope.ts` → `validate.ts` → `withHideOn` → the guards in cms, blog and catalog → the
   hero media property → docs.
3. Reveal: hook → Hero → Statement → CSS.
4. Social circles, then `moreLabelColor`.
5. Brand hover style + the disabled rule.
6. **Last**: the signup `buttonLook`, rebased onto `feat/194-newsletter-consents` once it is on
   `master`. If 194 has not landed by then, the merge request waits for it rather than conflicting
   with it.
7. Changesets (`specs/conventions/release-intent.md`): `contracts`, `page-builder-core`,
   `cms-components` minor; `cms`, `blog`, `catalog`, `newsletter` patch. The `cms-components`
   changeset says in one line that a reveal set on a block above the fold now plays on load.
   `pnpm install --lockfile-only` for the new dependency.
8. Verification: `pnpm run build:packages`, `pnpm -r run typecheck`, `pnpm -r run lint`, the
   targeted suites, `pnpm --filter '!backend' run test` (the packages), `check:naming`,
   `check:language`, and a grep of `backend/test/**` for every touched path (AGENTS.md traps).

## Risks

- **194 conflict**: contained by doing the signup last and rebasing (R-11).
- **`@scope` in the editor canvas iframe**: the same browser engine as the storefront; covered by
  the quickstart step that checks the canvas.
- **Hide-on `!important`**: a deliberate specificity change. Today nothing else sets `display` on
  that wrapper; the hide-on tests cover it.
- **Recorded read sizes** may move with the new files. Leave them inside the band; re-record only
  what the band refuses (`specs/conventions/check-estate.md`).

## Complexity Tracking

| Violation | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| New runtime dependency `postcss` in `@endora-commerce/page-builder-core` | The owner requires custom CSS to be validated by a real parser (R-3): syntax errors with a line and column for the editor, and structural rules (a single root rule, so no scope escape; allowed at-rules only) that are a tree walk, not a pattern. | A pattern list was rejected by the owner. `css-tree` would add a second CSS parser to a lockfile that already holds postcss 8.5 (through `storefront`). `lightningcss` ships a native binary per platform. postcss is imported only from a backend-only subpath, so no browser bundle grows. |
