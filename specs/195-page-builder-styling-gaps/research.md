# Research: Page builder styling gaps (195)

Each entry resolves one design question the specification leaves to the plan. Paths are relative
to the repository root.

---

## R-01. Where the custom CSS field lives: `withHideOn`

**Decision**: the field is added by `withHideOn` (`packages/page-builder-core/src/visibility/with-hide-on.tsx`),
beside `hideOn`, and rendered by its wrapper `HideOnBlock`.

**Rationale**:

- Every storefront page-builder block is wrapped by `withHideOn` — every component in
  `packages/cms-components/src/components/`, plus `RichContent`, `InsertBlock` and
  `InsertTemplate` in `packages/cms-components/src/index.ts`. One edit reaches all of them, which is
  what R-3 ("every block") asks for, and it is the precedent `hideOn` set.
- `HideOnBlock` already renders a wrapper `<div class="cmsc-pb-hide-on">` around each block, so the
  scope element exists; no block renders differently.
- `withHideOn` already composes `resolveFields`, so the field can sit in its own group without
  touching any block's own field list.

**Alternatives rejected**:

- *`enhancePageBuilderComponent`* (`page-builder-core/src/editor/enhance-component-config.ts`):
  editor-only; it adds fields, but rendering does not pass through it.
- *A field per block*: fifty edits, and a block added later would forget it.

**Editor placement**: `fieldTabForName` (`page-builder-core/src/editor/field-tabs.ts`) maps a field
name to a settings tab. A new `advanced` tab holds `customCss`; it is the last tab and is shown only
on blocks rendered through `withHideOn`.

---

## R-02. Containment: `@scope` around a `:scope` rule, keyed by a content hash

**Decision**: the stored text is never rewritten. At render, `HideOnBlock` emits

```html
<div class="cmsc-pb-hide-on" data-pb-css="h1a2b3c4">
  <style>@scope ([data-pb-css="h1a2b3c4"]) { :scope { …the stored text… } }</style>
  …block…
</div>
```

where `h1a2b3c4` is an FNV-1a 32-bit hash of the stored text, in hex.

**Rationale**:

- **Containment is real.** Wrapping in a selector (`[data-pb-css=x] { … }`) is not enough under
  native nesting: `& + p` and `& ~ *` match the wrapper's **siblings**, outside the block. Under
  `@scope`, a rule's subject must be inside the scope root's subtree, so no selector the editor
  writes can style an element outside the block, whatever combinator it uses. A nested `@scope`
  inside it is bounded by the outer one.
- **Top-level declarations and nested at-rules work** because the text sits inside a `:scope { }`
  style rule: native nesting gives bare declarations to `:scope` (the wrapper) and accepts nested
  rules (`& .x`, `.x`) and nested `@media` / `@supports` / `@container` with bare declarations.
- **Copy and paste carry no identifier (FR-004).** The attribute is a hash of the text, not the
  block id, so the same text in any block on any page yields the same rule. Two blocks with the
  same text share one hash; the duplicated rule is harmless.
- **No hydration mismatch.** The hash is a pure function of the stored string, identical on the
  server and in the browser.
- **Browser support.** Native nesting and `@scope` are both supported by current Chrome, Edge,
  Safari and Firefox. A browser without them ignores the rule: the block renders without its custom
  CSS, which is the same outcome as invalid CSS (FR-006) and never a broken page.

**Alternatives rejected**:

- *Rewriting selectors with a parser at render* (prefixing each selector): needs the parser in the
  browser bundle (the storefront renders blocks in a client component,
  `storefront/components/PageBuilderRender.tsx`), and a prefix still leaves sibling combinators open.
- *Scope by Puck block id*: copying the text would be fine, but two identical blocks would emit two
  rules, and an embedded block (`InsertBlock`) rendered twice would repeat its id.
- *React 19 hoisting (`<style href precedence>`)*: deduplicates into `<head>`, but the editor canvas
  renders in an iframe through a portal, where hoisting targets the wrong document. An inline
  `<style>` as the wrapper's first child behaves identically in both places.

**Consequence for `hideOn`**: a top-level `display` in custom CSS lands on the same wrapper that
`hideOn` hides. The hide-on rules (`.cmsc-pb-hide-on[data-hide-*]` in `cms-components.css`) gain
`!important`, so custom CSS can never reveal a block hidden at a breakpoint (spec edge case).

---

## R-03. Two validators: a full parse on save, a lexer at render

**Decision**:

1. **On save — `validateBlockCss(text)`**, using **postcss** (8.5.x, already in the lockfile through
   `storefront`). It parses `:scope{` + text + `\n}` and refuses (`BlockCssRefusal`) when:
   - the parse fails (postcss's `reason`, `line`, `column`);
   - the root holds anything but that one rule — a `}` in the text closed the wrapper;
   - a node is an at-rule other than `@media`, `@supports`, `@container` or `@scope` (a `@layer`
     block is refused too: its name is document-global and would reorder the page's layers);
   - a declaration's value contains `url(`, `image-set(`, `-webkit-image-set(`, `src(` or
     `expression(` (case-insensitive), or its property is `behavior` or `-moz-binding`;
   - the text contains `<` or `\` anywhere;
   - the text is longer than 4,000 characters.

   Each refusal carries the construct and the position.
2. **At render — `scopeBlockCss(text)`**, a ~60-line lexer with no dependency. It returns the
   `<style>` body or `null`. It walks the text tracking strings and comments, requires balanced
   braces outside them, and re-applies the token rules of (1): no `<`, no `\`, no forbidden
   function or at-rule name, and the length cap.

**Rationale**:

- R-3 asks for a real parser. Syntax errors with a line and column are what an editor needs, and
  the structural rules (one root rule, allowed at-rules) are a tree walk, not a regex.
- The render must not trust the database (FR-006). The two dangerous outcomes are leaving the
  `<style>` element and escaping the `:scope { }` braces; both are lexical. A backslash is refused
  outright, so no CSS escape can spell a forbidden name.
- postcss stays out of every browser bundle (R-04).

**Alternatives rejected**:

- *A pattern list only*: rejected by the owner (R-3).
- *`css-tree`*: a second CSS parser in the lockfile for no gain; postcss is already there.
- *`lightningcss`*: a native binary for each platform, heavier than the need.
- *Canonicalising and storing the parser's output*: the editor would see text they did not write,
  and the render would still have to re-check it.

---

## R-04. Where each piece lives

**Decision**:

| Piece | Home | Imported by |
| --- | --- | --- |
| `scopeBlockCss`, `blockCssHash` (lexer, no dependency) | `packages/page-builder-core/src/block-css/scope.ts`, exported from the main barrel | `withHideOn` (storefront and editor canvas) |
| `validateBlockCss`, `assertBlockCssInTrees` (postcss) | `packages/page-builder-core/src/block-css/validate.ts`, exported only from a new subpath `@endora-commerce/page-builder-core/block-css` | backend services only |
| postcss | a new `dependencies` entry of `@endora-commerce/page-builder-core` | — |

**Rationale**:

- The three backends that store page-builder trees — cms (pages, templates, blocks), blog (posts,
  categories) and catalog (product and category content) — cannot import one another's internals
  (constitution I). A shared library both already depend on is the one neutral home, and
  page-builder-core owns the block contract.
- A subpath that only backend code imports keeps postcss out of the admin and storefront bundles,
  which import the main barrel. `check:platform-surface` does not apply here; this is a library
  package, not `platform`.

**Alternative rejected**: *in the cms module, exposed as a port to blog and catalog*. It adds a
lifecycle edge (blog and catalog would depend on cms being present for a validation) to share a
pure function.

---

## R-05. Refusing on save

**Decision**: `assertBlockCssInTrees(languages)` walks each language tree, like `assertAnchors`
(`packages/modules/cms/src/backend/services/anchor-guard.ts:120`), and throws
`HttpError(422, PAGE_BUILDER_BLOCK_CSS_INVALID, message, { blockType, reason, line, column })` on
the first refusal. It runs beside `assertAnchors` in `cms-page-service.ts`, `cms-template-service.ts`
and `cms-block-service.ts`, and on the content writes of `blog-post-service.ts`,
`blog-category-service.ts` and `catalog/src/backend/commands/product-content-commands.ts`
(the category content write is located in the tasks).

**Rationale**:

- It is the existing pattern: a 422 with `details` that fills the error sentence's placeholders.
  The admin's error envelope already shows such a refusal on save, so the admin needs no new UI to
  report it.
- The writes already run through the Command Bus (constitution XIII). The guard runs before the
  write, so nothing is stored and nothing is audited.

**Editor feedback before saving**: the canvas uses the render path. While the text fails
`scopeBlockCss`, the canvas shows the block without it and the field shows a one-line notice ("This
CSS will not be applied — see the message when you save"). It needs no network call.

---

## R-06. The hero media height property

**Decision**: `--cmsc-hero-media-max-h`, defaulting to `none`, is read by the media above the
content (`.cmsc-pb-hero__media--above`, `cms-components.css:2179`). Under a cap, the frame keeps
its full width, its height becomes `min(ratio height, cap)`, and the image or video fills it with
`object-fit: cover` and the focal point's `object-position`. Media behind the content ignores it.

**Rationale**:

- One documented property is the contract R-4 asks for: a deployment's custom CSS depends on it and
  not on internal class names (FR-012).
- The frame reserves its ratio today so the page does not shift. A cap only lowers that
  reservation, so a page with the cap set still does not shift on load.

**Measured target (SC-004)**: with `@media (min-width: 768px) { --cmsc-hero-media-max-h:
max(200px, 96svh - 21rem) }` set on the hero, a 1536 × 730 viewport caps a 3.348:1 image at about
365 px, while on 1920 × 1080 and 1440 × 900 the cap is above the image's natural height.

---

## R-07. Entrance reveal on load: CSS animation from the first paint

**Decision**:

- A revealed element is rendered (server and client) with `data-cmsc-reveal-el="<effect>"`, and
  only in a live render, never in the editor canvas. The stylesheet plays a CSS `@keyframes`
  entrance on it from the first paint, inside `@media (prefers-reduced-motion: no-preference)`, and
  with "desktop only" inside `(min-width: 1024px)`. `animation-fill-mode: both` ends in the final
  state.
- On mount, `useReveal` handles each element separately:
  - **already on screen** → it does nothing; the CSS animation is playing or has played;
  - **off screen** → it sets `data-cmsc-reveal="pending"`, which cancels the animation and holds
    the hidden state, and flips it to `"done"` on intersection, which plays the entrance (as today).
- Without JavaScript, every element plays its entrance once at load and ends visible (FR-015).
  Elements below the fold play it unseen.

**Rationale**:

- R-1: no "visible, then hidden" frame, because nothing is hidden after the first paint for an
  element on screen. The cost — a text element is not a largest-contentful-paint candidate until
  it is opaque — is accepted by the owner.
- Elements below the fold keep today's scroll-triggered reveal. Hiding them at hydration shows no
  flash, because they are off screen.

**Consequence**: a block that already stores a reveal and stands above the fold (a section's
fade-up, a hero's or statement's reveal) starts animating on load once this ships. That is the
behaviour the editor chose and the defect this feature fixes. The changeset says so in one line.

**Alternative rejected**: *the hook adds `pending` on mount even when on screen, then `done` on the
next frame*. That is the "visible, hidden, animated" flash R-1 rules out, and it delays paint until
hydration.

---

## R-08. Hero reveal targets, independent observation, stagger restart

**Decision**:

- A new hero prop, `revealTargets: 'statement-and-body' | 'statement' | 'body'`. Unset means
  `statement-and-body`. It is a radio shown only when `reveal.effect` is not `none`.
- `useReveal` is called once per animated text: the statement and body get their own refs, and
  `contentRef` no longer carries the reveal.
- In the hero, `wordStart` for the body is `0` (FR-018). `cms.Statement` keeps heading and body as
  one unit (`rootRef`) with one continuous stagger, as the revised FR-018 states.

**Rationale**: a three-value radio says the same as a multi-select over two items with less UI. A
stored array (`reveal.elements`) would also widen the shared `revealSettingSchema`, which sections
reuse.

---

## R-09. "Words rise"

**Decision**: a new value `words-rise` in `revealSettingSchema.effect`
(`packages/contracts/src/page-builder-props.ts:251`), offered by `revealField()`
(`cms-components/src/fields/section-block-fields.ts:161`), which only `cms.Hero` and
`cms.Statement` use. It splits text into words exactly as `words` does. The stylesheet gives
`.cmsc-w` `display: inline-block` under this effect only, and animates `opacity 0 → 1` and
`translateY(20px) → 0` over 800 ms ease-out, staggered by 30 ms, capped at 1,600 ms as today.

**Rationale**: an effect value is one select option, not a second flag that means nothing without
`words`. The section reveal field (`page-builder-core/src/fields/section-field.tsx:812`) does not
offer it, and a section that stored it would render it as `fade-up`.

---

## R-10. Brand hover style

**Decision**: `buttons.hoverStyle?: 'shade' | 'invert'` in `cmsBrandTokensSchema`
(`packages/contracts/src/cms-brand.ts:119`), optional, so older brand rows parse unchanged.
`brandTokensToCss` (`packages/cms-components/src/brand/brand-css.ts:299`) writes it as one rule when
it is `invert` — the generator already writes rules, not only variables
(`[data-cmsb-scheme]`, `brand-css.ts:340`):

```css
.cmsc-btn[data-fill='solid']:hover:not(:disabled) {
  --cmsc-btn-bg: var(--cmsb-bg, #ffffff);
  --cmsc-btn-fg: var(--cmsc-btn-c);
  --cmsc-btn-border: var(--cmsc-btn-c);
}
```

The selector is finalised against the solid-fill mapping (`cms-components.css:4437-4444`): the
tasks either add a `data-fill` attribute in `ButtonView` (`ButtonView.tsx:26-31`) or list the four
solid classes.

- **FR-029**: a new `.cmsc-btn:disabled, .cmsc-btn[aria-busy='true']` rule pins the colours to the
  resting state and sets `cursor: progress`. There is no such rule today.
- **FR-030**: `assessBrandContrast` (`cms-brand.ts:283`) gains, under `invert`, `primary` and
  `secondary` against the default scheme background at 4.5:1. Like every other finding, it warns
  and does not block.
- **Admin**: one select in the Buttons section of `BrandPage.tsx` (:541-601).

**Alternative rejected**: *style queries on a custom property* (`@container style(--x: invert)`):
browser support is incomplete, and the generator writing a rule is already the pattern.

---

## R-11. Signup button look

**Decision**: `newsletter.Signup` (`cms-components/src/components/NewsletterSignupForm.tsx`, fields
at :549) gains `buttonLook` with the same `objectFields` as `forms.Form` (`forms/Form.tsx:47`):
`style`, `fill` and `size` from `BUTTON_SPEC_OBJECT_FIELDS` (`Button.tsx:189`).

- **Unset**: today's `<button class="cmsc-pb-signup__button">`, unchanged (FR-025, SC-001).
- **Set**: the button renders with `ButtonView`'s class set (`cmsc-btn cmsc-btn--<style>-<fill>
  cmsc-btn--<size>`) beside `cmsc-pb-signup__button`, with the icon and `disabled` as today. The
  signup's placement rules (`.cmsc-pb-signup__control .cmsc-pb-signup__button`,
  `cms-components.css:7329`) keep the inside placement's position, and the look supplies colour,
  height and fill.

**Ordering**: `feat/194-newsletter-consents` rewrites this component and is not on `master`. This
part is implemented last and rebased onto 194 before the merge request is opened. If 194 has not
landed by then, the merge request waits for it rather than conflicting with it.

---

## R-12. Social circles and the icon colour

**Decision**:

- `layout` (`Social.tsx:154`) gains `circles`: icons only, labels visually hidden (the accessible
  name stays), each link a circle of diameter `round(size × 2.2)` px, icon centred.
- `circleColor: createColorField(...)`, shown only for `circles`. Unset is
  `var(--cmsb-n-100, #f1f5f9)`.
- The icon colour moves from the react-icons `color` prop (written inline by `iconColorProps`,
  `utils/color-value.ts:30`) to a custom property on the link, `--cmsc-social-icon-c`, read by
  `.cmsc-pb-social__icon { color: var(--cmsc-social-icon-c, currentColor) }` — in **every** layout
  (FR-023). The SVG inherits `currentColor`, so a stylesheet can restyle it on hover without
  `!important`.
- In `circles`, `:hover` and `:focus-visible` set the circle to `--cmsb-color-primary` and the icon
  to `--cmsb-color-on-primary`, keeping the existing focus outline.

**Rationale**: the 2.2 ratio gives a 48 px circle for the default 22 px icon, the common touch
target (WCAG 2.5.8 needs 24 px; 44–48 px is the comfortable size). Moving the colour into a
property changes no pixel for existing layouts (SC-001) and is the actual cause of the `!important`
overrides.

---

## R-13. Read-more label colour

**Decision**: `moreLabelColor: createColorField({ label: 'Read-more label color' })` on
`cms.CarouselImage`, mirroring `cms.Hero.eyebrowColor` (`Hero.tsx:1209`), shown only when
`moreLabel` is set (the `MORE_LOOK_KEYS` guard, `CarouselImage.tsx:355`). The label's colour becomes
`moreLabelColor ?? captionStyle.color` (`CarouselImage.tsx:201`). The icon already inherits the
label's colour.

**Rationale**: R23 T436 — "per-text colours fold into the block's text colour; accents stay",
citing `eyebrowColor`. The read-more label is an accent. The brand has no single "accent" colour
token (only `accentGradient`), so a toggle would have nothing to point at.
