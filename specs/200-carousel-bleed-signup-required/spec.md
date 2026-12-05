# Feature Specification: Carousel bleed on both sides, and required topics marked

**Feature Branch**: `feat/200-carousel-bleed-signup-required`
**Created**: 2026-12-04
**Status**: Implemented
**Input**: Feedback from the same deployment as `specs/199-page-builder-instance-batch/`, after it
shipped.

## Rulings

- **R-1** **Bleed: on both sides** gets no new option. Its start and snap inset are fixed. The
  original design (`specs/163-page-builder-marketing-pages/` T068: "negative margin and matching
  padding") puts the first slide at the content edge and lets scrolled slides show to the
  window's edge. Today's start at the window's edge comes from the snap inset resolving to 0, and
  it also causes the jump after a scripted move. The owner ruled for a bug fix.
- **R-2** A required topics choice carries the consents' red asterisk after the legend. Screen
  readers hear the page language's "required" in the legend; `aria-required` is not allowed on a
  group.
- **R-3** Found while checking: the sign-up's six messages had no page-language text. A Polish page
  showed them in English, because a new block stores the English defaults. They now read the page
  language where the block keeps the English default or none.
- **R-4** One merge request for all three.

## User Scenarios & Testing

### User Story 1 — A gallery bleeds on both sides and starts at the content edge (P1)

Given a carousel of 6 images at 3.33 per view with **Bleed: on both sides**, a theme container
narrower than the window, **Scroll by: One slide** and an 800 ms transition:

1. The first image starts at the content edge.
2. Each click moves smoothly by one image and ends without a jump; the images scrolled past show
   on the left up to the window's edge.
3. **Bleed: at the end** is unchanged.

### User Story 2 — A visitor sees that a topic is required (P2)

1. With **A topic must be chosen** on and topics shown, the legend ends with the red asterisk;
   screen readers hear "(required)" in the page language.
2. With the option off, there is no asterisk and no extra words.

### User Story 3 — A Polish visitor reads Polish messages (P1)

1. A block that kept the English default messages, or has none, shows the subscribed, confirmation
   sent, consent missing, invalid e-mail, no topic and unavailable messages in the page language.
2. A message the editor wrote is shown as written.

## Requirements

- **FR-001** On both sides, the track's start inset and snap inset are the same length, measured
  from the carousel's width (`calc(50vw - 50cqw)`, the carousel being an inline-size container).
  A browser without container units keeps the percentage start inset.
- **FR-002** A scripted move's target (`k × slide stride`) is then a snap position.
- **FR-003** The legend's asterisk is `aria-hidden`. A visually hidden " (required)" comes from
  `CmsNewsletterSignupText.required`, which is the storefront's `newsletter.signup.required`, EN/PL,
  with English as the fallback.
- **FR-005** `message()` returns the block's text unless it is empty or equal to the English default,
  then `CmsNewsletterSignupText[key]` (storefront `newsletter.signup.<key>`, EN/PL), then English.
- **FR-004** The CMS and newsletter guides (EN/PL) describe both.
