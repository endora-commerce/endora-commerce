# Feature Specification: Product card look and carousel caption alignment

**Feature Branch**: `feat/198-product-card-look`
**Created**: 2026-12-04
**Status**: Draft
**Input**: A deployment reproducing an existing marketing site in the page builder asked for more
control over the product card shown by the product slider, and for image-carousel captions that
line up across a row. The request was reviewed against the R23 rule of
`specs/163-page-builder-marketing-pages/` (no options added only to match a measured page; tokens
and presets over per-element numbers; accents stay). Most of what survives is **parity**: the post
card of the latest-posts block already offers these options, and the product card does not. The
rest of the request is rejected below with its reason.

## Rulings this specification is built on

Owner decisions taken before this specification was written, agreed with the requesting
deployment. They are binding for the plan.

- **R-1** The product card gains the post card's look options, with the post card's names, values
  and defaults wherever the two cards share a concept — no new vocabulary.
- **R-2** The options belong to the product **listing** card, so the product grid gains them
  together with the product slider.
- **R-3** The card's short description gets a **tone** — muted (today's) or the text colour — not
  a free colour. Its default stays muted: changing the default would restyle every existing card.
- **R-4** Caption alignment is a property of the **row**, so it is a carousel option, not a slide
  option. It is set per breakpoint and reserves room for two lines; a longer caption is shortened
  with an ellipsis. There is no implicit rule that turns it off at one slide per view.
- **R-5** Rejected, and not to be reintroduced by the plan:
  - an option for the image's size inside its frame (percentage, maximum pixels, fit or fill) —
    today's inset image is kept;
  - a colour for the product name — the colour scheme carries it;
  - the icon of the card link placed before its text — the post card's icon after the text suffices;
  - a toggle for the link's underline on hover, the icon's size, and the zoom's scale or duration —
    today's values are kept;
  - the image-carousel read-more label's weight and its inset from the corner — both were removed
    on purpose in R23 (T445); the inset stays overridable through the block's custom CSS
    (`specs/195-page-builder-styling-gaps/`).
- **R-6** Everything ships in one merge request.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Product card that matches the site's design (Priority: P1)

An editor builds a product slider whose cards have square corners, a portrait image on phones and
a square one from tablets up, a larger product name, comfortable padding around the text, a
"More +" link aligned to the right, and an image that zooms slightly when the shopper points at
the card. They set each of these on the slider, with the same controls they already know from the
latest-posts block, and see the result in the editor canvas at once. The same controls are on the
product grid.

**Why this priority**: it is the request's core; without it the product cards cannot match the
rest of a designed page, while the post cards beside them can.

**Independent Test**: on one product slider set every new option to a non-default value, check the
card on phone, tablet and desktop widths; repeat on a product grid.

**Acceptance Scenarios**:

1. **Given** a product slider or grid with none of the new options set, **When** it renders,
   **Then** every card looks exactly as it does today, in every card style.
2. **Given** a corner choice of none, small, medium or large, **When** the card renders, **Then**
   the card and its image frame use that radius; unset keeps today's.
3. **Given** an image ratio of 70:100 (the reference's 160:229; custom ratios take numbers 1–100) on the base breakpoint and 1:1 from tablet, **When** the
   card is viewed on a phone and on a tablet, **Then** the image frame has that ratio at each width
   and the image stays inset and uncropped inside it.
4. **Given** the hover zoom on, **When** a shopper points at the card or reaches its link with the
   keyboard, **Then** the image scales up slightly inside its frame without the frame growing; a
   shopper who prefers reduced motion sees no zoom.
5. **Given** a name size from the type scale on one breakpoint and a custom pixel size on another,
   **When** the card is viewed at each width, **Then** the name has that size; a line height can
   be set only with the custom pixel size.
6. **Given** the card link aligned to the end with a plus icon and a weight of 500, **When** the
   showcase card renders, **Then** the link sits at the card's end edge, the icon follows the text,
   and the link's accessible name is unchanged.
7. **Given** card padding and text padding chosen per breakpoint, **When** the card renders,
   **Then** the space around the whole card and around the text under the image follow those
   choices at each width.
8. **Given** the hover zoom or the card link options on a card style that does not show the
   affected element, **When** the editor looks at the fields, **Then** fields that cannot apply are
   not offered.

---

### User Story 2 — Short description in the text colour (Priority: P2)

An editor wants the product's short description in the same colour as the rest of the card's text
rather than muted grey, without changing the colour scheme, which would also restyle other muted
texts on the page. They set the description tone to "text".

**Why this priority**: a visible difference on every card, with no acceptable workaround; but the
card is usable without it.

**Independent Test**: set the tone to "text" on a showcase slider and compare the description's
colour with the name's and with a muted text elsewhere in the same section.

**Acceptance Scenarios**:

1. **Given** no tone set, **When** the card renders, **Then** the description is muted, as today.
2. **Given** the tone "text", **When** the card renders, **Then** the description takes the
   colour-scheme text colour and every other muted text in the section is unchanged.
3. **Given** the card shows no description, **When** the editor looks at the fields, **Then** the
   tone field is not offered.

---

### User Story 3 — Captions that start on the same line across a row (Priority: P2)

An editor builds an image carousel of category tiles whose captions sit over the bottom of each
image. Some captions take one line and some two, so today their first lines start at different
heights. The editor turns on "Align captions" from the desktop breakpoint; every caption in the row
then starts on the same line. On phones, where one tile is shown at a time and some translations
need three lines, the option stays off and nothing is shortened.

**Why this priority**: a generic grid-of-tiles need, independent of the product card.

**Independent Test**: a carousel of four tiles, two with one-line and two with two-line captions,
alignment on from desktop; compare caption tops on desktop and on a phone.

**Acceptance Scenarios**:

1. **Given** alignment off (the default), **When** the carousel renders, **Then** every caption
   looks as it does today.
2. **Given** alignment on and captions of one and two lines, **When** the row renders, **Then**
   the first line of every caption starts at the same height and the read-more label, if any,
   keeps its place.
3. **Given** alignment on and a caption of three lines, **When** it renders, **Then** it shows two
   lines ending in an ellipsis, and its full text stays available to assistive technology.
4. **Given** alignment on from the desktop breakpoint only, **When** the carousel is viewed on a
   phone, **Then** captions render as today, unshortened.
5. **Given** a caption placed at the top, at the bottom, over the centre or below the image,
   **When** alignment is on, **Then** captions line up in every placement, and the room reserved
   follows the caption's own size at each breakpoint.
6. **Given** the carousel's grid layout, **When** alignment is on, **Then** captions line up the
   same way as in the carousel layout.
7. **Given** a server-rendered page, **When** it loads and hydrates, **Then** no caption moves.

### Edge Cases

- A product card in the compact, horizontal or default style: every new option that concerns an
  element the style shows applies to it; options for elements it does not show (the link, the
  description) are not offered, and a value stored while another style was chosen is ignored.
- A product with no image: the placeholder fills the frame at the chosen ratio and radius.
- A ratio stored in the product card's previous format (square, 4:3, 16:9, auto) is read as before.
- A custom ratio that is not two positive numbers is refused by the field and never stored.
- A per-breakpoint value set on one breakpoint only applies from that breakpoint up, as every other
  responsive field does.
- Caption alignment with no caption on some slides: the row still aligns the captions that exist.
- Caption alignment with the read-more label on the caption's edge: the caption keeps clear of
  the label, as today.
- A colour scheme with dark backgrounds: the "text" tone of the description follows the scheme's
  text colour, so it stays readable.

## Requirements *(mandatory)*

### Functional Requirements

**Product listing card (product slider and product grid)**

- **FR-001**: The product slider and the product grid MUST offer the card's corner radius with the
  values none, small, medium and large — the corner vocabulary of the other blocks; unset keeps
  today's look of each card style.
- **FR-002**: They MUST offer the image frame's ratio per breakpoint, from the standard aspect
  choices or a custom width:height, as the latest-posts block does; unset keeps today's square
  frame.
- **FR-003**: The image MUST stay inside its frame as today (inset, never cropped) at any ratio.
- **FR-004**: They MUST offer a hover zoom of the card's image, off by default, with the same scale
  and timing as every other hover zoom of the page builder, triggered by pointer hover and by
  keyboard focus within the card, and suppressed for reduced motion.
- **FR-005**: They MUST offer the product name's size per breakpoint, from the type scale or a
  custom pixel size, and the name's line height only with a custom pixel size (R23, T435).
- **FR-006**: On the showcase card style, they MUST offer the card link's alignment (start or end),
  its icon (none, arrow or plus, shown after the text) and its weight, with the latest-posts
  block's values.
- **FR-007**: They MUST offer the space around the whole card and the space around the text under
  the image, each per breakpoint, from the spacing tokens or a custom pixel value, as the
  latest-posts block does.
- **FR-008**: They MUST offer the short description's tone — muted (default) or text — read only
  when the card shows the description.
- **FR-009**: A field that cannot apply to the chosen card style or to the chosen text line MUST NOT
  be offered.

**Image carousel**

- **FR-010**: The carousel MUST offer "Align captions", on or off per breakpoint, off by default.
- **FR-011**: With alignment on at a breakpoint, every image slide's caption MUST reserve the height
  of two of its own lines, MUST start its text at the top of that room, and MUST shorten text
  longer than two lines with an ellipsis.
- **FR-012**: The caption's full text MUST remain available to assistive technology when shortened.
- **FR-013**: Alignment MUST apply in every caption placement and in both carousel layouts
  (carousel and grid), and MUST NOT move the read-more label.
- **FR-014**: Alignment MUST be decided by the page's styles alone, so server rendering and the
  hydrated page agree and nothing shifts after load.

**Both**

- **FR-015**: No stored content MUST need a migration. Every new field unset MUST render exactly
  today's markup and look.
- **FR-016**: Every new editor label and option MUST be available in English and Polish.
- **FR-017**: The editor and engineer documentation of the product slider, the product grid and the
  carousel MUST describe the new options, in English and Polish.

### Key Entities

- **Product listing card options**: the look options stored on a product slider or product grid
  block and passed to every card it renders — corner radius, image ratio per breakpoint, hover
  zoom, name size and line height, card link alignment, icon and weight, card and text padding per
  breakpoint, description tone.
- **Caption alignment**: an on/off value per breakpoint stored on a carousel block, read by the
  image slides it holds.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Every existing product slider, product grid and carousel renders unchanged with no
  new option set — every existing test of those blocks passes without being edited.
- **SC-002**: An editor can reproduce the requesting deployment's product card (square corners,
  portrait image on phones and square from tablet, 24 px bold name, 16 / 8 px text padding, "More +"
  at the end, hover zoom) with native options only — no custom CSS — and the result is visually
  consistent with the reference at 375, 768, 1024 and 1440 px.
- **SC-003**: With caption alignment on, the first lines of all captions in a row start within
  1 px of each other at every breakpoint where it is on, for captions of one and two lines.
- **SC-004**: Loading a page with caption alignment on records no layout shift attributable to the
  captions.
- **SC-005**: Every option the latest-posts card and the product card share has the same label,
  values and default on both blocks.
- **SC-006**: Text with the "text" description tone and every new link weight meets WCAG 2.2 AA
  contrast in the default colour schemes.

## Assumptions

- "Visually consistent" is the bar, not pixel parity (R23): the image's size inside its frame and
  the micro-details listed in R-5 differ from the reference and that is accepted by the requesting
  deployment.
- The hover zoom's scale and timing are those of the existing page-builder hover zoom (1.05 over
  400 ms).
- Two lines is the right reserved height for caption alignment; a deployment whose captions need
  three lines at some width leaves the option off at that width.
- Card padding on the showcase style replaces only the spacing it names; the image frame's own
  background and the card's divider are unchanged.

## Out of scope

- Everything listed in R-5.
- A product card colour option of any kind other than the description tone.
- Caption alignment for slide types other than the image slide (the split slide has no caption of
  this kind).
