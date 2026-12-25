# Contract: storefront rendering, structured data and presence

Reference storefront (`storefront/`), Next.js App Router, Server Components (Principle VII).

## 1. Presence

- Every surface below renders only when `modules.isPresent('product_reviews')`
  (`getServerContext()`); otherwise **nothing** is fetched and nothing rendered — no empty section,
  no placeholder (Principle XVII).
- `storefront/app/(account)/account/reviews/layout.tsx` (serving `/account/reviews`; amendment WL-1,
  research R-32 D10) calls `requireModulePresent('product_reviews')`
  (not-found while off), and the account navigation entry in `storefront/app/(account)/layout.tsx`
  is conditioned on the same presence.
- **No exception** (owner ruling S4). The e-mail withdrawal page `storefront/app/consent/withdraw/page.tsx`
  and the account consent list `storefront/app/(account)/account/communication-consents/` are **not** this
  module's surfaces: they belong to `customer_accounts`' communication-consent register (PR R,
  `contracts/communication-consents.md` §7), which cannot be switched off, so they render whether this
  module is on or off.
- The checkout's `ReviewRequestConsentField` and the account page's consent toggle (PR E) render only
  under the same presence, and the checkout server action posts a consent only when the field was
  rendered and ticked (§7).
- A channel whose public read answers `offered: false` renders nothing.

## 2. Product page (`storefront/app/(catalog)/p/[slug]/page.tsx`)

- Data: `getProductReviewsPage(productId, page)` in `storefront/lib/api/product-reviews.ts`, tagged
  `PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS.product(productId)`; page from `?reviewsPage=` read through
  `storefront/lib/url-typed-values.ts` (positive integer, else 1).
- **Streamed, never awaited** *(amended 2026-12-23, PR C3)*: `startProductReviews`
  (`storefront/lib/reviews/product-reviews-read.ts`) starts the read once the product is known; the
  inline summary, the section and the `Product` JSON-LD each wait for it inside their own `Suspense`, so
  the first byte does not. The read never rejects and gives up after 3 s; without it the page has no
  reviews and the plain `Product`. Consequence: the server still renders the reviews into the same
  response, but a browser without JavaScript does not display them. *Coordinator ruling of
  2026-12-23*, recorded in FR-035 and User Story 3. The form's own no-JavaScript path stays, for a page
  whose scripts have not loaded yet.
- Near the title: `RatingSummaryInline` (stars + average + count, an anchor link to `#reviews`, where
  the verification statement is), only when `reviewCount > 0`.
- Section `<section id="reviews" aria-labelledby="reviews-heading">` placed before the related-products
  hook: heading, `RatingSummary` (average, count, 1–5 distribution bars with text equivalents), the
  the verification statement directly above the list (FR-090: `verificationStatement` when not null,
  else the built-in default for `statementPolicy` — the weakest policy the visible reviews were
  collected under, computed by the backend, research R-27 — in the page language, §6), the list (`<article>`
  per review: stars with `aria-label` "Rated 4 out of 5", title as `<h3>`, body as escaped text with
  line breaks, display name or *Anonymous customer*, `<time datetime>`, language label when it differs
  from the page, exactly one verification marker of FR-092 mapped from `verification` + `imported`
  (`order` → *Verified purchase*, `source` → *Verified purchase (previous shop)*, `none` + imported →
  *Imported, not verified*, `none` + not imported → *Not verified*), the
  *Edited by the shop* marker when `editedByShop`, the shop reply), pagination links
  `?reviewsPage=N#reviews` (`rel="prev"/"next"` not used; plain links), and the write area:
  - anonymous → *Sign in to write a review* link to the sign-in page with a return path;
  - signed-in → `ReviewForm` (client component: star radio group as `fieldset` with five labelled
    radios, title, text with counter, display name prefilled with *Shown publicly as: …* beside it,
    updated as the field changes and showing the *Anonymous customer* label when empty (FR-011,
    review N11); submits through a server action to
    `POST /api/v1/product-reviews`; success message differs for `pending` and `approved`); when
    `eligibility.reason` is `already_reviewed`, a link to edit in the account; when
    `purchase_required`, the explanation; when `on_behalf`, no form and a short reason (FR-010a) — the
    account's own list then offers no edit or delete either.
  - per review, signed-in non-author → *Report* (client, PR C) with a reason select.
- Accessibility: WCAG 2.2 AA per `.claude/skills/ux-laws/SKILL.md`; the form works without JavaScript
  (server action + native radios); focus moves to the status message after submit.
- No layout shift: the place of the inline summary is sent with the page, 24 px high and wide enough for
  the longest count, and stays when there is nothing to show; the section is below the fold.
- A link to `#reviews` arrives before the streamed section: `ScrollToReviews` goes to it once it is there,
  unless the reader has scrolled.

## 3. Structured data — `withProductReviewsJsonLd`

`storefront/lib/seo/product-reviews-json-ld.ts`:

```ts
export function withProductReviewsJsonLd(
  product: Record<string, unknown>,          // catalog's structuredDataJsonLd, '@type': 'Product'
  page: ProductReviewsPage | null,           // null when the module is absent or offered = false
): Record<string, unknown>;
```

- Returns `product` unchanged when `page` is null or `page.summary.reviewCount === 0`, or when
  `product['@type'] !== 'Product'`.
- Otherwise returns a copy with:

```json
{
  "aggregateRating": {
    "@type": "AggregateRating",
    "ratingValue": 4.3,
    "ratingCount": 27,
    "reviewCount": 19,
    "bestRating": 5,
    "worstRating": 1
  },
  "review": [
    {
      "@type": "Review",
      "name": "Title or omitted",
      "reviewBody": "Body or omitted",
      "datePublished": "2026-11-02",
      "author": { "@type": "Person", "name": "Anna K." },
      "reviewRating": { "@type": "Rating", "ratingValue": 5, "bestRating": 5, "worstRating": 1 }
    }
  ]
}
```

  `reviewCount` is omitted when `textReviewCount` is 0. `review` lists the reviews rendered on this
  page **that have a display name**; an *Anonymous customer* review counts in `aggregateRating` but is
  not listed (FR-038, review N10), and `review` is omitted when none is left. The `labels.anonymous`
  parameter is therefore dropped from the signature. Nothing is added to any other JSON-LD object on the page.
- `<ProductJsonLd product={product.structuredDataJsonLd} reviews={reviews} />` replaces the current
  render call and applies it once the reviews are read; the existing `<` escaping stays in `JsonLd`.
- `seo.ts` is unchanged (research R-12 §4).

## 4. Listing tiles

*Amended 2026-12-23 (PR C3):* a listing waits at most 500 ms for its averages (`readProductRatings`) and
is shown without them otherwise. `catalog` and `search` have them; `c/[slug]` gets the same call and
prop after the filter landing pages (`specs/218-filter-landing-pages/`), which change that page.

- Listing routes (`storefront/app/(catalog)/c/[slug]`, `catalog`, `search`) fetch
  `getProductReviewSummaries(productIds)` once per 60 products of a page (tag `product_reviews:summaries`) when
  present, and pass `{ averageRating, reviewCount }` to `ProductCard` through a new optional `rating`
  prop; `ProductCard` renders `RatingStars` + count when the prop is set, nothing otherwise. The
  stars and count are a link to `<product URL>#reviews`, so the verification statement is one click
  from every star rating shown (FR-037, review S16; tested in T070).

## 5. Account

- `/account/reviews` (`storefront/app/(account)/account/reviews/` — the route group adds no segment,
  so the directory sits under the existing `account` segment; research R-32 D10): own reviews with status, rejection reason label,
  reply; edit (same form) and delete (confirm). PR C.
- PR E adds the *Review requests* consent toggle on the same page: unticked unless a consent is
  active; switching on posts `{ source: 'account', textHash }` (the hash of the text shown, research
  R-28), switching off sends `DELETE`; the consent text from the state read is shown beside it; shown
  while `offered || active`. On `409 COMMUNICATION_CONSENT_TEXT_CHANGED` the page re-reads the state
  and shows the new text with a message asking to confirm again.
  The section answers for itself, under its own heading, which takes the focus: what was saved
  (`?status=`), what failed (`?requestsError=<code>`, in words about the consent), and, when the state
  cannot be read, one line with *Try again* and the way to *E-mail consents*. After every answer the box
  shows what is stored. A consent that is active already is not posted again. In a session opened on the
  customer's behalf there is no box, only *Withdraw the consent* while one is active.

## 6. Messages

`storefront/lib/i18n/messages/reviews.ts` (`defineMessages`, `en-US` + `pl-PL`): section heading,
summary texts with `{count}` / `{average}`, distribution labels, verification statements
(`policy.signed_in`, `policy.verified_buyers`), verified badge, anonymous author, language label,
form labels, validation messages per error code, report reasons, account page copy, withdrawal page
copy, the verification markers (`marker.order`, `marker.source`, `marker.imported`, `marker.none` —
*Not verified* / *Niezweryfikowana*, `marker.edited`), the *Shown publicly as* hint
and the two built-in verification statements. The consent **text** itself is not storefront copy: it
comes from the backend state read (research R-28), so the stored text is the shown text.

Built-in statements (FR-091, rulings OQ-7 and S2), en-US and pl-PL (quoted copy). Each statement is
**composed** from: an opening chosen by `statementPolicy`; one clause per term of the shared rule
definition `PRODUCT_REVIEW_VERIFICATION_RULE` (`packages/contracts/src/product-reviews.ts`); the
*Not verified* and imported-reviews clauses; one moderation clause chosen by the channel's
`moderation_mode` (which the public read also answers, as `moderationMode`); and a closing whose
reasons list is built from `PRODUCT_REVIEW_REJECTION_REASONS`, `other` included (review S1):

```ts
export const PRODUCT_REVIEW_VERIFICATION_RULE = {
  /** Terms that remove or withhold the badge — FR-012 (b)–(e), ruling S2. */
  excludes: ['awaiting_payment', 'payment_failed', 'cancelled', 'refunded_in_full', 'returned_in_full'],
  /** Terms that keep or grant it — rulings OQ-7, S2; FR-012 (a). */
  keeps: ['deferred_payment', 'organisation_order', 'complaint_money_goods_kept', 'partial_return'],
} as const;
export const PRODUCT_REVIEW_REJECTION_REASONS =
  ['spam', 'offensive', 'off_topic', 'personal_data', 'not_a_product_review', 'other'] as const;
// storefront clause keys: statement.rule.excludes.<term>, statement.rule.keeps.<term>,
// statement.moderation.<mode>, statement.reason.<code>
```

The verification service's tests take one case per term from the same constant (each `excludes` term
must remove or withhold the badge, each `keeps` term must keep or grant it), and a storefront test
asserts that both built-in statements, in both languages, render exactly one clause per rule term,
exactly the moderation clause of the given mode, and one reason label per code — so the published
description and the behaviour cannot drift apart unnoticed (tasks T035c, T068a). Composed texts
(shown with `moderation_mode = manual`):

- `statement.signed_in` — en: "Reviews are written by customers signed in to their account in this
  shop. A review marked 'Verified purchase' comes from a customer whose order of this product in our
  shop we have confirmed. An order counts once it is paid, or from placement when it was placed on
  deferred payment terms (trade credit settled by a later invoice); an order awaiting payment or whose payment failed
  does not count. An order placed by the customer's company counts when the customer's role lets them
  see the company's orders. An order does not count if it was cancelled, refunded in full, or if the
  product was returned in full. A complaint settled with money while the customer kept the product,
  or a partial return, does not remove the mark. Reviews marked 'Not verified' come from customers
  for whom we found no such order. Reviews marked 'Imported, not verified' come from our previous shop; 'Verified
  purchase (previous shop)' means that shop confirmed the purchase. Every review is read by our staff
  before it is published. We publish positive and negative reviews alike and reject a review only for
  a listed reason (spam, offensive content, off-topic, personal data, not about the product, or
  another reason we record), never because of its rating." — pl:
  "Opinie wystawiają klienci zalogowani na swoje konto w naszym sklepie. Opinia oznaczona
  „Zweryfikowany zakup” pochodzi od klienta, którego zamówienie tego produktu w naszym sklepie
  potwierdziliśmy. Zamówienie jest brane pod uwagę po opłaceniu albo od złożenia, jeśli złożono je z
  odroczonym terminem płatności (kredyt kupiecki rozliczany późniejszą fakturą); zamówienie oczekujące na
  płatność albo z nieudaną płatnością nie jest brane pod uwagę. Zamówienie złożone przez firmę klienta
  jest brane pod uwagę, gdy rola klienta pozwala mu widzieć zamówienia firmy. Zamówienie nie jest
  brane pod uwagę, jeśli zostało anulowane, w całości zwrócono za nie pieniądze albo produkt zwrócono
  w całości. Reklamacja rozpatrzona zwrotem pieniędzy, gdy klient zatrzymał produkt, ani częściowy
  zwrot nie odbierają oznaczenia. Opinie oznaczone „Niezweryfikowana” pochodzą od klientów, dla których
  nie znaleźliśmy takiego zamówienia. Opinie oznaczone „Zaimportowana, niezweryfikowana” pochodzą z naszego poprzedniego
  sklepu; „Zweryfikowany zakup (poprzedni sklep)” oznacza, że zakup potwierdził tamten sklep. Każdą
  opinię przed publikacją czyta nasz zespół. Publikujemy opinie pozytywne i negatywne i odrzucamy
  opinię wyłącznie z podanego powodu (spam, treści obraźliwe, nie na temat, dane osobowe, nie dotyczy
  produktu albo inny powód, który odnotowujemy), nigdy z powodu wystawionej oceny."
- `statement.verified_buyers` — the same, with the first two sentences replaced — en: "Only customers
  who bought this product in our shop can review it: we check every review written in this shop
  against our orders." — pl: "Opinię może wystawić wyłącznie klient, który kupił ten produkt w naszym
  sklepie: każdą opinię napisaną w tym sklepie sprawdzamy w naszych zamówieniach." (Imported reviews
  were not checked against this shop's orders; the imported-reviews clause says how they are marked —
  re-review N-new-2.) The rule, marker, moderation and closing clauses follow
  unchanged (the *Not verified* clause stays: a page can be read before its summaries are recomputed).
- Moderation clauses (`statement.moderation.<mode>`), in place of "Every review is read…" —
  `manual`: en "Every review is read by our staff before it is published." / pl "Każdą opinię przed
  publikacją czyta nasz zespół."; `auto_approve_verified`: en "Reviews marked 'Verified purchase' are
  published at once; other reviews are read by our staff first." / pl "Opinie oznaczone „Zweryfikowany
  zakup” publikujemy od razu; pozostałe najpierw czyta nasz zespół."; `auto_approve_all`: en "Reviews
  are published at once, except those our filters hold, and our staff check them afterwards." / pl
  "Opinie publikujemy od razu, z wyjątkiem zatrzymanych przez nasze filtry, a nasz zespół sprawdza je
  po publikacji." (FR-017's hold rules apply under both automatic modes.)

## 7. Checkout consent field (PR E; research R-29, ruling OQ-8; generic mechanism #2681)

- `storefront/components/reviews/ReviewRequestConsentField.tsx`, rendered by
  `storefront/app/(commerce)/checkout/page.tsx` beside the existing optional-module sections, only when
  `modules.isPresent('product_reviews')`, the shopper is signed in, the account was read and nobody acts on its behalf, and the consent state read answers
  `offered && !active` with a `wording`. A native, **unticked** checkbox `name="reviewRequestConsent"` in its own
  `fieldset`, with the backend's consent text as its label and, outside the label, the notice with the link to
  the privacy policy in a new tab; not pre-ticked, not required, not grouped
  with the terms acceptance or a newsletter box.
- The checkout server action, **after** `placeOrder` succeeds and only when the box was ticked, calls
  `POST /api/v1/me/product-reviews/request-consent` with `{ source: 'checkout', orderId, textHash }` —
  `textHash` from the state read that rendered the label, carried in a hidden field (research R-28); a
  failure, a `409 COMMUNICATION_CONSENT_TEXT_CHANGED` included, is
  logged (ids and the error code only, never the consent text) and swallowed — the confirmation is
  shown either way, no consent row exists, no review request will be sent, and the account toggle
  still offers consent (FR-066).
- When #2681 delivers a generic checkout slot, this section moves into it unchanged.
- With the module absent nothing is fetched or rendered and the action never posts a consent. Error codes are mapped to keys; an unknown code renders the generic failure (module-i18n URL
rule).
