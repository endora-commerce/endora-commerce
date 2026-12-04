# Feature Specification: Carousel scroll step, sign-up form look, tab editing and columns in tabs

**Feature Branch**: `feat/199-page-builder-instance-batch`
**Created**: 2026-12-04
**Status**: Implemented
**Input**: A deployment that builds its marketing site in the page builder (the same one as
`specs/198-product-card-look/`) reported two requests and two editing problems. The requests were
reviewed against the R23 rule of `specs/163-page-builder-marketing-pages/`: no options added only
to match a measured page; tokens and presets over per-element numbers.

## Rulings this specification is built on

Owner decisions, agreed with the requesting deployment. They bind the plan.

- **R-1** A **Column** inside a tab or accordion panel must offer duplicate, drag and insert, as a
  Column anywhere else in a Row. This is a defect, not an option.
- **R-2** The editor gets a **tab switcher** in the selected block's action bar, like the
  carousels' page navigation. It changes only what the editor shows and never **Tab shown at
  first**. Selecting a block of a hidden panel opens its tab.
- **R-3** Carousels gain **Scroll by**: **View** (today's, the default) or **One slide**, per
  breakpoint. The speed is the existing transition duration and easing; no new timing option.
- **R-4** `newsletter.Signup` gains:
  - size (a type token or Custom px, per breakpoint) and weight for its labels — the e-mail
    label shares the topics legend's style;
  - a separate size and weight for the topic labels;
  - size and italics for the consents and the footnote, as block settings, because the consent
    texts are translated definitions;
  - an **Outline** e-mail field: transparent, with the border, text and placeholder in the text
    colour.
- **R-5** Rejected: **bold links in the consents**. Underlined links in the text colour are
  readable on a dark footer, and the deployment agreed. This follows the hover-underline toggle
  rejected in 198.
- **R-6** Everything ships in one merge request.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — A Column in a tab can be duplicated (P1)

An editor building a contact page where each tab holds a Row of person cards selects a Column and
duplicates it.

**Acceptance**:

1. **Given** a Row inside a tab panel, **when** a Column of it is selected, **then** its action
   bar offers duplicate, and drag and insert are allowed.
2. The same holds inside an accordion item.
3. A Column outside a Row still offers none of the three.

### User Story 2 — An editor works on a tab that is not shown (P1)

1. **Given** a selected Tabs block (or a block inside one of its panels), **when** the editor
   presses **Next tab**, **then** the canvas shows the next panel. The bar reads
   "n / count: name". **Tab shown at first** is unchanged, and nothing enters the undo history.
2. **When** the switch is made from a block inside a panel, **then** the Tabs block becomes
   selected, so the bar stays on screen.
3. **When** a block of a hidden panel is selected in the outline, **then** its tab opens.
4. A published page always opens at **Tab shown at first**.

### User Story 3 — A carousel moves by one slide (P2)

1. **Given** six slides at 3.33 per view and **Scroll by: One slide**, **when** the visitor clicks
   next three times, **then** the track moves by one slide each time and the third click reaches
   the end. The dots show four positions.
2. **Given** **View** on phones and **One slide** from desktop, each breakpoint pages as chosen.
3. Unset, a carousel pages exactly as before. The option is hidden under the fade effect and in
   the grid layout.

### User Story 4 — A sign-up form fits a dark footer (P2)

1. Label size and weight style the e-mail label, the attributes' labels and the topics legend.
2. Topic size and weight style the topic labels only.
3. Consent and footnote size and italics style the consents and the footnote. Links keep today's
   look.
4. **Outline** gives a transparent e-mail field (and attribute fields) with a 1 px text-colour
   border, text-colour text and a dimmed text-colour placeholder, with the button beside it or
   inside it.
5. Every option unset renders today's markup.

## Requirements *(mandatory)*

- **FR-001** `cms.Column` permissions resolve the Column's parent from Puck's own index, at any
  depth, including slots inside array fields' items (US1).
- **FR-002** The editor's previewed tab is kept in Puck's ui state, per Tabs block, and is never
  written to page data or the undo history (US2).
- **FR-003** The action bar shows previous / next tab and "n / count: name" when the selected block
  is a Tabs block or lies inside one of its panels, and only when the block has more than one tab
  (US2).
- **FR-004** Selecting a block in a hidden panel opens that panel (US2).
- **FR-005** `scrollBy` is `'view' | 'slide'` or responsive. It is offered on every carousel
  using the shared track fields, hidden under fade and in the grid layout, and empty by default
  (US3).
- **FR-006** With `'slide'`, one arrow click or autoplay step moves by one slide stride. The dots,
  the arrows' disabled ends and the loop count positions (US3).
- **FR-007** The sign-up options of R-4 are written only when set. Sizes follow the shared text
  style (token or Custom px, per breakpoint), and their px fields show only with Custom (US4).
- **FR-008** Field labels are translated in English and Polish in the owning modules' bundles
  (cms, catalog, blog, newsletter).
- **FR-009** The CMS and newsletter module guides document the options, with their Polish pages.

## Success Criteria

- **SC-001** Every acceptance scenario above has an automated test.
- **SC-002** Unset, no existing page changes its markup.
