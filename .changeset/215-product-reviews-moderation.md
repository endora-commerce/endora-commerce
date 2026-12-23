---
"@endora-commerce/mod-product-reviews": minor
---

`product_reviews` lets administrators moderate reviews through the admin API (still **off** by default, and still without an admin screen or a storefront page):

- Two permissions: `product_reviews:read` (list, detail, summaries) and `product_reviews:moderate` (approve, reject with a reason code, bulk approve or reject of up to 200 chosen reviews, redact, set or remove the shop's reply, dismiss reports, delete). Every write is one audited Command that takes a row lock and checks the review's version, in a bulk request too; audit state holds field names and codes, never a text, a name or the replaced text of a redaction.
- An administrator limited to chosen organisations reaches only their customers' reviews, and a product hidden from the administrator hides its reviews. The verifying order is answered only to an administrator who can read that order.
- A review that starts waiting notifies administrators in the bell, at most once per review per day, while the platform-wide `product_reviews.notify_pending` setting is on and `admin_notifications` is present.
- Every review change, and a change of a channel setting the public answers depend on, revalidates the storefront; the daily maintenance revalidates everything when those settings changed while nothing heard it. An author's edit of a published review now revalidates too.
- The author's write routes are bounded at 60 requests per account an hour in each API process, refused ones included (`429 RATE_LIMITED`). An anonymous public read is cacheable for a minute, varied by channel, host, language and credentials; an identified reader's answer is `private, no-store`.
- An account without a name is proposed no display name, instead of a fixed word.

The admin routes answer `503 MODULE_DISABLED` while the module is off.
