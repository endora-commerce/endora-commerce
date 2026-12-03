# Feature Specification: Page builder styling gaps — entrance reveal, signup button look, social circles, read-more colour, per-block custom CSS

**Feature Branch**: `feat/195-page-builder-styling-gaps`
**Created**: 2026-12-02
**Status**: Draft
**Input**: A deployment reproducing an existing marketing site in the page builder found five
things the editor cannot set today. Each was reviewed against the R23 rule of
`specs/163-page-builder-marketing-pages/` (no options added only to match a measured page; tokens
and presets over per-element numbers; accents stay) and reshaped into a generic capability. Four
become block or brand options; the fifth — a height cap on the hero's media tied to the viewport —
is deliberately **not** a hero option: it is served by a new per-block custom CSS field plus one
documented CSS custom property.

## Rulings this specification is built on

Owner decisions taken before this specification was written. They are binding for the plan.

- **R-1** The entrance reveal of an element already on screen at load plays as a CSS animation from
  the first paint, not by hiding server-rendered content after hydration. The cost to the largest
  contentful paint of a text element that animates in is accepted.
- **R-2** A button's hover treatment is a **brand** setting that applies to every page-builder
  button. No block carries hover colours of its own.
- **R-3** The per-block custom CSS field is on **every** page-builder block, is available to
  everybody who may edit the content (no separate permission), and is validated by a real CSS
  parser, not a pattern list.
- **R-4** The hero media height cap is not a hero option. A deployment sets it through custom CSS
  against a documented custom property.
- **R-5** Everything ships in one merge request.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Style one block with custom CSS (Priority: P1)

A content editor needs a visual adjustment the block's options do not offer — for example, capping
the hero image's height on short laptop screens so the hero title stays above the fold. They open
the block's settings, write a few lines of CSS in a "Custom CSS" field, and see the result in the
editor canvas at once. When they later build another page with a similar block, they copy the same
snippet into it and get the same result, because the snippet names nothing that belongs to the
first block.

**Why this priority**: it is the one capability that removes the need for a new block option every
time a deployment wants a look the builder does not offer, and it carries the hero height case
(R-4) on its own.

**Independent Test**: add CSS to one hero, publish, and confirm the rule applies to that hero and
to no other element on the page; paste the same snippet into a second hero on another page and
confirm the same result.

**Acceptance Scenarios**:

1. **Given** a hero whose image is above its content, **When** the editor sets the documented media
   height property in the hero's custom CSS to a value tied to the viewport height, **Then** on a
   short viewport the image is no taller than that value, keeps filling its width, is cropped
   around its focal point, and the hero title is visible without scrolling; on a tall viewport,
   where the image's natural height is below the cap, the image is unchanged.
2. **Given** two blocks of the same type on one page, **When** only the first has custom CSS,
   **Then** the second renders exactly as before.
3. **Given** custom CSS that uses a media query and a nested selector, **When** the page renders,
   **Then** both apply, inside that block only.
4. **Given** custom CSS that loads an external resource or breaks out of its style element,
   **When** the editor saves, **Then** the save is refused with a message naming the offending
   construct, and nothing is stored.
5. **Given** a block is duplicated in the editor, **When** the copy renders, **Then** it carries the
   same custom CSS and applies it to itself.
6. **Given** a block with custom CSS, **When** it is viewed in the editor canvas, **Then** the CSS
   applies there too and does not affect the editor's own interface.

---

### User Story 2 — Entrance reveal that actually plays on a hero (Priority: P1)

An editor sets a word-by-word entrance on a hero. Today nothing happens: the hero is on screen at
load, and the reveal deliberately skips anything already on screen. With this change the chosen
hero texts animate in on load, each text animates on its own when it comes into view, and the
editor can choose which of the hero's texts animate and pick a "words rise" variant in which every
word also moves up into place.

**Why this priority**: the editor already offers the setting and it silently does nothing on the
block it matters most for — a defect, not a gap.

**Independent Test**: a hero at the top of a page with the reveal set on its body text only;
reload and observe the body animate while the title and statement stay static.

**Acceptance Scenarios**:

1. **Given** a hero visible at load with a word reveal set on its body only, **When** the page
   loads, **Then** the body's words animate in and the title and statement are static from the
   first paint.
2. **Given** a hero whose body is below the first screen, **When** the page loads, **Then** the
   body is not animated until it is scrolled into view, and then it animates.
3. **Given** a hero with both statement and body animated and the body appearing separately,
   **When** the body animates, **Then** its first word starts without a delay inherited from the
   statement's word count.
4. **Given** the "words rise" effect on a statement block, **When** it comes into view, **Then**
   each word fades in while moving up from slightly below its place, one after another.
5. **Given** a visitor who prefers reduced motion, or a "desktop only" reveal on a viewport below
   the desktop breakpoint, **When** the page loads, **Then** nothing animates and all text is in its
   final state.
6. **Given** JavaScript is unavailable, **When** the page loads, **Then** no text ever stays hidden.
7. **Given** the editor canvas, **When** a block with a reveal is edited, **Then** nothing animates.

---

### User Story 3 — Social icons in circles (Priority: P2)

An editor builds a footer whose social links are icons inside filled circles that change colour
on hover. They choose the "Circles" layout on the social block, pick the circle colour, and the
circle turns to the brand's primary colour with an on-primary icon when a visitor points at it or
reaches it with the keyboard.

**Why this priority**: a common footer pattern that today needs `!important` overrides, because
the icon colour is written inline.

**Independent Test**: set the layout to Circles on a social block and hover and tab through the
icons.

**Acceptance Scenarios**:

1. **Given** the Circles layout, **When** the block renders, **Then** each icon sits centred in a
   circle whose diameter follows the icon size, filled with the chosen circle colour, with the icon
   in the block's icon colour (or the network's brand colour when that option is on).
2. **Given** the Circles layout, **When** a visitor hovers or focuses a link with the keyboard,
   **Then** the circle takes the brand's primary colour and the icon its on-primary colour, and a
   visible focus indicator remains.
3. **Given** any existing layout with no new setting, **When** the block renders, **Then** it looks
   as it did before this feature.
4. **Given** any layout, **When** a deployment stylesheet or the block's custom CSS restyles the
   icon colour on hover, **Then** it takes effect without `!important`.

---

### User Story 4 — Newsletter signup button that matches the site's buttons (Priority: P2)

An editor wants the newsletter signup button to look like the other buttons on the page. They
choose its style, fill and size with the same controls the form block offers. Separately, a brand
manager chooses on the brand screen that buttons invert on hover — the solid fill gives way to the
background colour with the label and border in the button's colour — and every page-builder
button, the signup's included, follows.

**Why this priority**: the signup button is the one page-builder button that cannot match the
rest; the hover treatment is a site-wide look, so it belongs to the brand.

**Independent Test**: set a secondary outline look on a signup block in both button placements;
switch the brand hover style and hover several kinds of button.

**Acceptance Scenarios**:

1. **Given** a signup block with no button look set, **When** it renders, **Then** the button looks
   as it does today.
2. **Given** a button look set, **When** the button is placed beside the field and when it is placed
   inside it, **Then** the look applies in both placements, with or without an icon.
3. **Given** the brand hover style "invert", **When** a visitor hovers a solid page-builder button,
   **Then** its fill becomes the background colour and its label and border take the button's
   colour; outline and text buttons keep today's hover.
4. **Given** the brand hover style is unset or "shade", **When** a button is hovered, **Then** it
   behaves as today.
5. **Given** a disabled button (for example while the signup is submitting), **When** it is
   hovered, **Then** its look does not change.

---

### User Story 5 — Read-more label in an accent colour (Priority: P3)

On an image carousel slide, the "Read more" label in the image corner must stand out in the
brand's primary colour while the caption stays neutral. The editor sets the label's colour, as
they already can for a hero's eyebrow.

**Why this priority**: a small accent; today it needs an `!important` override.

**Independent Test**: set a label colour on one carousel image and compare it with an unset one.

**Acceptance Scenarios**:

1. **Given** no label colour, **When** the slide renders, **Then** the label takes the caption's
   colour, as today.
2. **Given** a label colour (a brand token or a hex value), **When** the slide renders, **Then** the
   label and its icon take that colour and the caption does not.

### Edge Cases

- Custom CSS that is empty or only whitespace stores nothing and renders nothing.
- Custom CSS stored before a validation rule tightened, or written to the database directly, is
  validated again at render; if it fails, the block renders without it and the page still renders.
- Custom CSS on a block hidden at a breakpoint (`hideOn`) does not reveal it.
- A top-level selector such as `body` or `:root` in custom CSS cannot reach outside the block: it
  is always read relative to the block.
- Custom CSS that exceeds the length limit is refused on save with the limit stated.
- The media height property set on a hero whose media is behind the content has no effect: there
  the media fills the hero, whose height is governed by its minimum height.
- A hero reveal where every animated element is chosen off behaves as no reveal.
- A hero reveal on an element that is empty animates nothing and breaks nothing.
- The Circles layout with "use brand colours" on: the circle hover still uses the brand's primary
  colour, not the network colour.
- A brand "invert" hover whose background and button colours fail contrast is reported by the
  brand screen's contrast check, like the existing hover check.
- Pages, reusable blocks and templates all render custom CSS the same way.

## Requirements *(mandatory)*

### Functional Requirements

**Per-block custom CSS (US1, R-3, R-4)**

- **FR-001**: Every page-builder block rendered on the storefront MUST offer a "Custom CSS" text
  field in its settings, in an advanced group apart from the block's own options.
- **FR-002**: The CSS MUST apply only to the block it is set on and to that block's descendants.
  Every rule in it MUST be read relative to the block, so no selector can match an element outside
  it.
- **FR-003**: The field MUST accept declarations at the top level (applied to the block itself),
  nested rules with relative selectors, and nested `@media`, `@supports` and `@container` rules.
- **FR-004**: The stored CSS MUST NOT contain anything that identifies the particular block, so the
  same text pasted into another block of any page has the same effect there.
- **FR-005**: Saving MUST refuse, with a message naming the construct and its position, CSS that:
  does not parse; contains a construct that loads a resource or paints another element (`url()`,
  `image()`, `image-set()`, `src()`, `element()`, `-moz-element()`, `@import`, `@font-face`) or
  takes a box out of the page (`position: fixed`, added after review) or registers a document-global name (`@keyframes`, `@property`,
  `@namespace`, `@charset`, `@layer`, `@page`); contains legacy script-bearing values
  (`expression()`, `behavior`, `-moz-binding`); contains a character sequence that could end the
  style element; or exceeds 4,000 characters.
- **FR-006**: The storefront render MUST validate the stored CSS again and render a block whose CSS
  fails without that CSS, without failing the page.
- **FR-007**: The CSS MUST apply in the editor canvas as on the storefront, and MUST NOT affect the
  editor's interface.
- **FR-008**: Duplicating, copying and pasting a block MUST carry its custom CSS.
- **FR-009**: Anyone who may edit the content MUST be able to edit the field (R-3). Changes to it
  are part of the content write and are audited with it.
- **FR-010**: A block with no custom CSS MUST render the same markup as before this feature.
- **FR-011**: The hero MUST read the maximum height of its media above the content from a
  documented CSS custom property, defaulting to no limit. When the cap applies, the image or video
  MUST keep its full width and be cropped around its focal point.
- **FR-012**: The documentation for engineers and editors MUST list the custom properties that are
  supported targets for custom CSS, state that other class names are internal and may change
  between releases, and give the hero height cap as a worked example.

**Entrance reveal (US2, R-1)**

- **FR-013**: An element with a reveal that is on screen when the page loads MUST play its entrance
  from the first paint, without first showing its final state and then hiding it.
- **FR-014**: An element with a reveal that is off screen at load MUST keep today's behaviour: it is
  revealed the first time it comes into view, once.
- **FR-015**: Reduced-motion preference, the desktop-only setting, the editor canvas and the absence
  of JavaScript MUST each leave all content in its final, visible state, as today.
- **FR-016**: The hero MUST let the editor choose which of its texts the reveal applies to, among
  the texts that support it today (statement and body). Unset MUST mean both, as today.
- **FR-017**: Each animated hero text MUST be revealed on its own, when that text comes into view,
  not with the whole content stack.
- **FR-018**: The word stagger MUST restart from the first word in every independently revealed
  text. Texts revealed together as one unit (the statement block's heading and body) keep one
  continuous stagger, as today.
- **FR-019**: A "words rise" effect MUST be offered wherever the word reveal is offered (hero and
  statement block): each word fades in while rising into place from slightly below, one after the
  other. Its duration, distance and stagger are fixed by the system, not editor options.

**Social circles (US3)**

- **FR-020**: The social block MUST offer a "Circles" layout: icons only, each centred in a circle
  whose diameter is proportional to the icon size, with each link keeping its accessible name.
- **FR-021**: The Circles layout MUST offer one circle colour (brand token or hex value); unset
  MUST use a light neutral colour.
- **FR-022**: In the Circles layout, hover and keyboard focus MUST change the circle to the brand's
  primary colour and the icon to the brand's on-primary colour, with a visible focus indicator.
- **FR-023**: The icon colour MUST be styled so a stylesheet can override it on hover or focus
  without `!important`, in every layout.
- **FR-024**: Existing layouts with no new setting MUST render as they do today.

**Signup button look and brand hover style (US4, R-2)**

- **FR-025**: The newsletter signup block MUST offer a button look — style, fill and size — with the
  same controls as the form block's button. Unset MUST render today's button.
- **FR-026**: The button look MUST apply in both button placements and with or without an icon.
- **FR-027**: The brand MUST offer a button hover style with two values: "shade" (today's) and
  "invert". Unset MUST mean "shade".
- **FR-028**: With "invert", every primary and secondary solid page-builder button MUST, on hover,
  take the background colour as its fill and its own (hover) colour for its label and border;
  outline and text buttons, and light and dark solid buttons, MUST keep today's hover. (Amended
  during implementation: a light or dark button inverted would put its label on a background of
  its own tone.)
- **FR-029**: A disabled button MUST NOT change its look on hover under either hover style.
- **FR-030**: The brand screen's contrast check MUST cover the "invert" hover state.

**Read-more label colour (US5)**

- **FR-031**: The image carousel slide MUST offer a read-more label colour (brand token or hex
  value), as the hero offers an eyebrow colour. Unset MUST keep the caption's colour. The label's
  icon MUST follow the label colour.

**Compatibility (all stories)**

- **FR-032**: No stored content MUST need a migration. Every new field unset MUST render exactly
  as before this feature.
- **FR-033**: Every new editor label and message MUST be available in English and Polish.

### Key Entities

- **Block custom CSS**: a text value on any page-builder block: the CSS written by the editor,
  relative to the block. Stored with the block's other settings.
- **Hero reveal target set**: which of the hero's texts (statement, body) an entrance reveal
  applies to; part of the hero's reveal setting.
- **Reveal effect**: gains a "words rise" value beside none, fade-up and words.
- **Brand button hover style**: "shade" or "invert", part of the brand's button settings.
- **Social circle colour**: the fill of the circles in the Circles layout.
- **Read-more label colour**: an accent colour on an image carousel slide.
- **Hero media height property**: a documented CSS custom property, not stored data.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Every existing page-builder block snapshot and visual test passes unchanged with no
  new field set.
- **SC-002**: A hero visible at load with a word reveal shows the animation on 100 % of loads on a
  desktop viewport with motion allowed, and shows no frame in which visible text disappears.
- **SC-003**: Every construct listed in FR-005 is refused on save in an automated test, and the same
  stored value is dropped at render.
- **SC-004**: With the documented height property set to `max(200px, 96svh - 21rem)` from the
  tablet breakpoint up, a hero whose image is above its content shows its title without scrolling
  on a 1536 × 730 viewport, and its image is unchanged on 1920 × 1080 and 1440 × 900 viewports.
- **SC-005**: A custom CSS snippet copied from one block to a block of the same type on another page
  gives the same rendered result with no edit.
- **SC-006**: The social Circles layout and the signup button meet WCAG 2.2 AA: 3:1 for the focus
  indicator and the circle against its surroundings, 4.5:1 for the icon and label in every state.
- **SC-007**: No deployment needs an `!important` override to reproduce any of the five looks this
  specification covers.

## Assumptions

- The newsletter signup block is being changed by `feat/194-newsletter-consents`, which is not yet
  on `master`. The signup work in this feature lands after it and is rebased onto it; it does not
  touch the consent behaviour.
- Custom CSS is not offered in the e-mail builder: e-mail clients do not support scoped style
  elements, and e-mail blocks are a different catalogue.
- The storefront sends no Content-Security-Policy today. If one is introduced later, the custom CSS
  style elements will need a nonce; that is outside this feature.
- **Accepted risk (review of #2176).** Custom CSS can still place an absolutely positioned element
  over the blocks around it, because an absolute box is placed against its nearest positioned
  ancestor, which may lie outside the block; confining that fully (`contain: paint`) would also clip
  what a block legitimately draws beyond its box (a full-window hero image). For cms editors this is
  no new reach (raw HTML and raw JS blocks exist); for blog and catalog editors it is, and it is
  accepted under R-3. `position: fixed`, which covers the window without depending on the layout, is
  refused. The editor documentation says so in its Custom CSS section.
- Editors who can edit content are trusted with presentation (R-3). The validation in FR-005 is
  about what CSS can load or reach, not about what it can make a block look like: a block can be
  made unreadable by its own CSS, and that is the editor's responsibility.
- Reveal timings for the existing effects are unchanged; only the new "words rise" effect has new
  values.
- The light neutral default circle colour and the circle-to-icon size ratio are design defaults,
  chosen in the plan and reviewed against the UX laws.
