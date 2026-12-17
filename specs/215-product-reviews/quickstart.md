# Quickstart: verifying product reviews by hand

Prerequisites: `pnpm run build:packages`, `pnpm run dev:infra`, `pnpm run setup` (runs every install
hook), `pnpm run dev`. Admin at the dev admin URL, storefront at the dev storefront URL, a seeded B2C
customer and a product available on the default channel.

## After PR A — foundation

1. `/platform/modules`: *Product reviews* is listed **off**. Switch it on; the sidebar shows nothing
   yet (screens arrive in PR B).
2. `pnpm --filter backend exec tsx scripts/check-entity-tenant-classification.ts --list | grep -i review`
   lists `ProductReview`, `ProductReviewReport` customer-scoped and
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
5. Switch the module off: `GET /api/v1/admin/product-reviews` → 503 `MODULE_DISABLED`; sidebar,
   palette and both tabs are gone; switch on: all back.

## After PR C — storefront

1. Open the product page without JavaScript: summary near the title, *Reviews* section with the
   approved review, *Sign in to write a review*.
2. View source: one `application/ld+json` with `"@type":"Product"` containing `aggregateRating`
   (`ratingCount` equal to the stated count) and a `review` array. Paste the URL into Google's Rich
   Results test (staging) — *Review snippets* valid.
3. Sign in, write a review; account → *My reviews* lists it as awaiting moderation; edit, delete.
4. Second channel with pool `own`: the product page shows no reviews; set both channels to `shared`:
   it shows them.
5. Category page: tiles of reviewed products show stars.
6. Switch the module off: product page source has no review markup and no `aggregateRating`.

## After PR D — import

1. Admin → *Import / export* → *Product reviews* → upload `fixtures/product-reviews-sample.csv`
   (in the module's test fixtures) with *Dry run*: the report lists the intentionally bad rows.
2. Import: reviews appear with their original dates; import again: `skippedDuplicates` equals the row
   count, no new reviews.

## After PR E — review requests

1. Settings: `requests_enabled` on for the channel, `request_delay_days` 0.
2. Move an order of the customer to *completed*; within 15 minutes (or trigger the scheduler in dev)
   the dev mail catcher shows one e-mail listing the order's products with links to the review form.
3. Click the opt-out link: confirmation page; a new completed order produces no e-mail.
