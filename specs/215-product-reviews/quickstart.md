# Quickstart: verifying product reviews by hand

Prerequisites: `pnpm run build:packages`, `pnpm run dev:infra`, `pnpm run setup` (runs every install
hook), `pnpm run dev`. Admin at the dev admin URL, storefront at the dev storefront URL, a seeded B2C
customer and a product available on the default channel. For a walk on a production build, seed first:
the demo seed refuses `NODE_ENV=production`.

## After PR A — foundation

1. `/platform/modules`: *Product reviews* is listed **off**. Switch it on; the sidebar shows nothing
   yet (screens arrive in PR B).
2. `pnpm --filter backend exec tsx scripts/check-entity-tenant-classification.ts --list | grep -i review`
   lists `ProductReview`, `ProductReviewReport`, `ProductReviewAuthorWrite` customer-scoped and
   `ProductReviewRatingSummary` global.
3. Insert a review for a customer with SQL (the write API arrives in PR B), then anonymise that
   customer (admin → customer → delete, then the anonymise action): the review's
   `customer_account_id`, `organization_id` and `display_name` are null and the audit log holds one
   `product_review.erase_personal_data` entry with counts only. An account with no reviews records
   no entry.

## After PR B — write and moderate

1. As the customer, `POST /api/v1/product-reviews` with `{ productId, rating: 4, title: "Solid",
   body: "Works." }` and the session cookie → `201`, `status: "pending"`.
2. Admin → *Catalog → Reviews* (or ⌘K "reviews"): the review is in *Pending*. Approve it; the audit
   log shows `product_review.approve` with `changedFields`-style state and no title/body.
3. Product editor → *Reviews* tab shows the review and a one-row channel summary (1 review, 4.0).
4. Settings → *Product reviews* → set `moderation_mode` to `auto_approve_all` for the channel; a new
   review from another customer is approved at once; one containing `http://` stays pending.
5. Reject a review without a reason (refused), with *Other* and no note (refused), with *Spam* (done).
6. Open an approved review → *Edit text*: replace a phone number in the text with reason *Personal
   data*; the drawer shows *Edited by the shop*; the audit entry shows `changedFields: ["body"]` and
   the reason code, and neither the old nor the new text.
7. Verification: a customer who has a completed, paid order of the product writes a review of it after
   placing the order, and the review is verified. Create and settle a return of all its units for that order (admin → Returns): within a
   minute the review's verification shows none and the product's verified count drops; its status is
   unchanged.
7a. Payment (ruling S2): a second customer places an order of the product by bank transfer and
   leaves it awaiting payment; their review shows no verification. Mark the order paid (admin →
   order → payment status): within a minute the review is verified. A credit-limit order counts from
   placement.
7b. On the *Pending* tab there is no rating filter or sort, and the header shows the oldest pending
   age; on *All*, filter rating = 1 and select rows: *Reject* is disabled.
8. Switch the module off: `GET /api/v1/admin/product-reviews` → 503 `MODULE_DISABLED`; sidebar,
   palette and both tabs are gone; switch on: all back.

## After PR C — storefront

1. Open the product page (the page source holds the same section; both are streamed, so a browser without
   JavaScript displays neither, FR-035): summary near the title, *Reviews* section with the
   verification statement above the list (the built-in text for the weakest policy the visible
   reviews were collected under, in English and, on the Polish page, in Polish), the approved review
   with its marker — a storefront review without a qualifying order says *Not verified* —, *Sign in
   to write a review*. Set the channel to `verified_buyers` while that unverified review is visible:
   the statement stays the `signed_in` one until it is gone.
   Set `verification_statement` for the channel to `{"pl-PL": "…"}`: the Polish page shows it, the
   English page still shows the default.
2. View source: one `application/ld+json` with `"@type":"Product"` containing `aggregateRating`
   (`ratingCount` equal to the stated count) and a `review` array. Paste the URL into Google's Rich
   Results test (staging) — *Review snippets* valid.
3. Sign in, write a review; account → *My reviews* lists it as awaiting moderation; edit, delete.
4. Second channel with pool `own`: the product page shows no reviews; set both channels to `shared`:
   it shows them.
5. Category page: tiles of reviewed products show stars, linking to the product page's `#reviews`.
6. Switch the module off: product page source has no review markup and no `aggregateRating`.

## After PR D — import

1. Admin → *Import / export* → *Product reviews* → upload `backend/test/fixtures/product-reviews/import-sample.csv`:
   the report lists the intentionally bad rows.
2. Import: reviews appear with their original dates; rows with `verified_at_source = true` show
   *Verified purchase (previous shop)* on the product page, the others *Imported, not verified*;
   import again: every accepted row is reported unchanged, no new reviews. A row without `source` or
   `external_id` is refused.

## After PR R — the communication-consent register

1. `check-entity-tenant-classification --list | grep -i communication` lists
   `CustomerCommunicationConsent` customer-scoped.
2. Signed in, open *Account → Communication consents*: an empty list (no module registers a purpose
   yet); `POST /api/v1/communication-consents/withdraw` with a random token answers
   `422 COMMUNICATION_CONSENT_LINK_INVALID` and writes nothing.
3. On a channel with a URL language prefix, follow a withdrawal link: it lands on the prefixed
   `/pl/consent/withdraw` and the button withdraws.
4. Amendment WL-1: alter one character of the token in a withdrawal link and follow it, signed out: the
   browser lands on `/pl/consent/withdraw/invalid` (no token in the address bar), in Polish, saying only
   that the link no longer works, with one button *Zaloguj się, aby zarządzać zgodami na e-maile*.
   Press it and sign in: the browser ends on `/pl/account/communication-consents?at=consents` with focus on
   the list's heading. Signed in, the same page offers *Zarządzaj zgodami na e-maile* straight to the list.
   Follow the original (valid) link again after withdrawing: the same confirmation, and no new audit entry.
   Grant the consent again (the purpose module's own toggle) and follow the original link once more: it
   now lands on the *link no longer works* page, and the new consent stays active.

## After PR E — review requests with consent

1. Settings: `requests_enabled` on for the channel, `request_delay_days` 0, and the channel's *Legal name of
   the sender* and *Privacy policy address*: without both no consent is offered.
2. As a customer without consent, complete an order: nothing is scheduled.
3. Checkout again: an **unticked** *review requests* checkbox appears; tick it and place the order. The
   database holds one `customer_communication_consents` row (purpose `product_reviews.review_requests`)
   with source `checkout`, provenance the order id, the language, the text shown and its hash. Account → *My reviews* shows the toggle on.
4. Move that order to *completed*; within 15 minutes (or trigger the scheduler in dev) the dev mail
   catcher shows one e-mail listing the order's products with review links and a withdrawal link.
5. Follow the withdrawal link: the address bar shows `/consent/withdraw` with no token; confirm: the consent row has `withdrawn_at` and `email_link`; a new
   completed order produces no e-mail, and checkout shows the unticked box again.
6. Grant the consent again, then switch the module off: checkout and the account page show neither
   the box nor the toggle; every reviews route answers 503, with no exception. The withdrawal link of
   an earlier e-mail and *Account → Communication consents* still work, because they are
   `customer_accounts`' (owner ruling S4). Switch it on without withdrawing: the consent applies again.
