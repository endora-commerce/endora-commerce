# Contract: storefront rendering, structured data and presence

Reference storefront (`storefront/`), Next.js App Router, Server Components (Principle VII).

## 1. Presence

- Every surface below renders only when `modules.isPresent('product_reviews')`
  (`getServerContext()`); otherwise **nothing** is fetched and nothing rendered — no empty section,
  no placeholder (Principle XVII).
- `storefront/app/(account)/reviews/layout.tsx` calls `requireModulePresent('product_reviews')`
  (not-found while off), and the account navigation entry in `storefront/app/(account)/layout.tsx`
  is conditioned on the same presence.
- `storefront/app/reviews/consent/withdraw/page.tsx` (PR E) likewise.
- The checkout's `ReviewRequestConsentField` and the account page's consent toggle (PR E) render only
  under the same presence, and the checkout server action posts a consent only when the field was
  rendered and ticked (§7).
- A channel whose public read answers `offered: false` renders nothing.

## 2. Product page (`storefront/app/(catalog)/p/[slug]/page.tsx`)

- Data: `getProductReviewsPage(productId, page)` in `storefront/lib/api/product-reviews.ts`, tagged
  `PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS.product(productId)`; page from `?reviewsPage=` read through
  `storefront/lib/url-typed-values.ts` (positive integer, else 1).
- Near the title: `RatingSummaryInline` (stars + average + count, an anchor link to `#reviews`), only
  when `reviewCount > 0`.
- Section `<section id="reviews" aria-labelledby="reviews-heading">` placed before the related-products
  hook: heading, `RatingSummary` (average, count, 1–5 distribution bars with text equivalents), the
  the verification statement directly above the list (FR-090: `verificationStatement` when not null,
  else the built-in default for `policy` in the page language, §6), the list (`<article>`
  per review: stars with `aria-label` "Rated 4 out of 5", title as `<h3>`, body as escaped text with
  line breaks, display name or *Anonymous customer*, `<time datetime>`, language label when it differs
  from the page, the verification marker of FR-092 mapped from `verification` + `imported`, the
  *Edited by the shop* marker when `editedByShop`, the shop reply), pagination links
  `?reviewsPage=N#reviews` (`rel="prev"/"next"` not used; plain links), and the write area:
  - anonymous → *Sign in to write a review* link to the sign-in page with a return path;
  - signed-in → `ReviewForm` (client component: star radio group as `fieldset` with five labelled
    radios, title, text with counter, display name prefilled; submits through a server action to
    `POST /api/v1/product-reviews`; success message differs for `pending` and `approved`); when
    `eligibility.reason` is `already_reviewed`, a link to edit in the account; when
    `purchase_required`, the explanation.
  - per review, signed-in non-author → *Report* (client, PR C) with a reason select.
- Accessibility: WCAG 2.2 AA per `.claude/skills/ux-laws/SKILL.md`; the form works without JavaScript
  (server action + native radios); focus moves to the status message after submit.
- No layout shift: the inline summary reserves its height; the section is below the fold.

## 3. Structured data — `withProductReviewsJsonLd`

`storefront/lib/seo/product-reviews-json-ld.ts`:

```ts
export function withProductReviewsJsonLd(
  product: Record<string, unknown>,          // catalog's structuredDataJsonLd, '@type': 'Product'
  page: ProductReviewsPage | null,           // null when the module is absent or offered = false
  labels: { anonymous: string },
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

  `reviewCount` is omitted when `textReviewCount` is 0. `review` lists exactly the reviews rendered
  on this page (FR-038). Nothing is added to any other JSON-LD object on the page.
- `<JsonLd data={withProductReviewsJsonLd(product.structuredDataJsonLd, reviewsPage, …)} />` replaces
  the current render call; the existing `<` escaping stays in `JsonLd`.
- `seo.ts` is unchanged (research R-12 §4).

## 4. Listing tiles

- Listing routes (`storefront/app/(catalog)/c/[slug]`, `catalog`, `search`) fetch
  `getProductReviewSummaries(productIds)` once per page (tag `product_reviews:summaries`) when
  present, and pass `{ averageRating, reviewCount }` to `ProductCard` through a new optional `rating`
  prop; `ProductCard` renders `RatingStars` + count when the prop is set, nothing otherwise.

## 5. Account

- `/account/reviews` (route group `(account)`): own reviews with status, rejection reason label,
  reply; edit (same form) and delete (confirm). PR C.
- PR E adds the *Review requests* consent toggle on the same page: unticked unless a consent is
  active; switching on posts `{ source: 'account' }`, switching off sends `DELETE`; the consent text
  from the state read is shown beside it; shown while `offered || active`.

## 6. Messages

`storefront/lib/i18n/messages/reviews.ts` (`defineMessages`, `en-US` + `pl-PL`): section heading,
summary texts with `{count}` / `{average}`, distribution labels, verification statements
(`policy.signed_in`, `policy.verified_buyers`), verified badge, anonymous author, language label,
form labels, validation messages per error code, report reasons, account page copy, withdrawal page
copy, the verification markers (`marker.order`, `marker.source`, `marker.imported`, `marker.edited`)
and the two built-in verification statements. The consent **text** itself is not storefront copy: it
comes from the backend state read (research R-28), so the stored text is the shown text.

Built-in statements (FR-091, ruling OQ-7), en-US and pl-PL (quoted copy). Each statement is
**composed** from an opening sentence chosen by the policy, one clause per term of the shared rule
definition `PRODUCT_REVIEW_VERIFICATION_RULE` (`packages/contracts/src/product-reviews.ts`), and a
fixed closing:

```ts
export const PRODUCT_REVIEW_VERIFICATION_RULE = {
  /** Terms that remove the badge — FR-012 (c)–(e). */
  excludes: ['cancelled', 'refunded_in_full', 'returned_in_full'],
  /** Terms that keep it — ruling OQ-7. */
  keeps: ['complaint_money_goods_kept', 'partial_return'],
} as const;
// storefront clause keys: statement.rule.excludes.<term>, statement.rule.keeps.<term>
```

The verification service's tests take one case per term from the same constant (each `excludes` term
must remove the badge, each `keeps` term must keep it), and a storefront test asserts that both
built-in statements, in both languages, render exactly one clause per term — so the published
description and the behaviour cannot drift apart unnoticed (tasks T035c, T068a). Composed texts:

- `statement.signed_in` — en: "Reviews are written by customers signed in to their account in this
  shop. A review marked 'Verified purchase' comes from a customer whose order of this product in our
  shop we have confirmed. An order does not count if it was cancelled, refunded in full, or if the
  product was returned in full. A complaint settled with money while the customer kept the product,
  or a partial return, does not remove the mark. Reviews marked 'Imported' come from our previous
  shop; 'Verified purchase (previous shop)' means that shop confirmed the purchase. We publish
  positive and negative reviews alike and reject a review only for a listed reason (spam, offensive
  content, off-topic, personal data, not about the product), never because of its rating." — pl:
  "Opinie wystawiają klienci zalogowani na swoje konto w naszym sklepie. Opinia oznaczona
  „Zweryfikowany zakup” pochodzi od klienta, którego zamówienie tego produktu w naszym sklepie
  potwierdziliśmy. Zamówienie nie jest brane pod uwagę, jeśli zostało anulowane, w całości zwrócono za
  nie pieniądze albo produkt zwrócono w całości. Reklamacja rozpatrzona zwrotem pieniędzy, gdy klient
  zatrzymał produkt, ani częściowy zwrot nie odbierają oznaczenia. Opinie oznaczone „Zaimportowana”
  pochodzą z naszego poprzedniego sklepu; „Zweryfikowany zakup (poprzedni sklep)” oznacza, że zakup
  potwierdził tamten sklep. Publikujemy opinie pozytywne i negatywne i odrzucamy opinię wyłącznie z
  podanego powodu (spam, treści obraźliwe, nie na temat, dane osobowe, nie dotyczy produktu), nigdy z
  powodu wystawionej oceny."
- `statement.verified_buyers` — the same, with the first two sentences replaced — en: "Only customers
  who bought this product in our shop can review it: we check every review against our orders." — pl:
  "Opinię może wystawić wyłącznie klient, który kupił ten produkt w naszym sklepie: każdą opinię
  sprawdzamy w naszych zamówieniach." The rule clauses and the closing follow unchanged.

## 7. Checkout consent field (PR E; research R-29, ruling OQ-8; generic mechanism #2681)

- `storefront/components/reviews/ReviewRequestConsentField.tsx`, rendered by
  `storefront/app/(commerce)/checkout/page.tsx` beside the existing optional-module sections, only when
  `modules.isPresent('product_reviews')`, the shopper is signed in, and the consent state read answers
  `offered && !active`. A native, **unticked** checkbox `name="reviewRequestConsent"` in its own
  `fieldset`, with the backend's consent text as its label; not pre-ticked, not required, not grouped
  with the terms acceptance or a newsletter box.
- The checkout server action, **after** `placeOrder` succeeds and only when the box was ticked, calls
  `POST /api/v1/me/product-reviews/request-consent` with `{ source: 'checkout', orderId }`; a failure is
  logged (ids and the error code only, never the consent text) and swallowed — the confirmation is
  shown either way, no consent row exists, no review request will be sent, and the account toggle
  still offers consent (FR-066).
- When #2681 delivers a generic checkout slot, this section moves into it unchanged.
- With the module absent nothing is fetched or rendered and the action never posts a consent. Error codes are mapped to keys; an unknown code renders the generic failure (module-i18n URL
rule).
