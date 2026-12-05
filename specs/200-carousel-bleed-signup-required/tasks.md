# Tasks: Carousel bleed on both sides, and required topics marked

- [x] T001 [US1] Test `packages/cms-components/src/components/carousel/carousel-bleed.test.tsx`
  (stylesheet): the container, equal start and snap insets in `cqw` with the percentage fallback,
  and `bleed-end` unchanged.
- [x] T002 [US1] `styles/cms-components.css`: `.cmsc-pb-carousel--bleed-both` container and
  insets.
- [x] T003 [US2] Tests `packages/cms-components/src/components/newsletter-signup-required.test.tsx`
  and `storefront/test/lib/newsletter-signup-text.test.ts`.
- [x] T004 [US2] `NewsletterSignupForm.tsx` legend; `render-context.tsx` `required`; storefront
  `newsletter-signup-text.ts` and `core.ts` keys. The feature 169 snapshot is updated: only its
  legend gains the asterisk.
- [x] T006 [US3] Test `newsletter-signup-messages.test.tsx`; `message()` with the page language;
  storefront `newsletter.signup.{pending,active,consent,email,topics,unavailable}` EN/PL.
- [x] T005 Docs EN/PL with pins; changesets; tests, typecheck and lint.
