---
title: Product reviews
description: Ratings and texts signed-in customers write about products — how they are written, verified, published, counted and anonymised.
---

# Product reviews

The **Product reviews** module (`product_reviews`) is where ratings and texts customers write about
products live. A review belongs to a product, never to one of its variants, and carries the sales
channel and the language it was written in.

:::note

This version of the module has the storefront API: signed-in customers can write, edit and delete
reviews, and anyone can read the published ones. It has no admin screen and no storefront page yet,
and an operator cannot yet approve or reject a review. Under the default publishing setting every
review waits for the shop, so until the moderation screens arrive a review is published only on a
channel set to publish reviews at once.

:::

## Switching the module on and off {#switching-the-module}

The module is **off** on a fresh installation. The switch is on the **Modules** screen of the admin
panel (`/platform/modules`), and the setting behind it is `product_reviews.enabled`.

Switching the module off deletes nothing: reviews, reports and settings stay in the database and are
there when it is switched back on. Removing the module for good drops its tables with everything in
them.

## Writing a review {#writing-reviews}

Only a signed-in customer can write a review; there is no anonymous one. The customer, the
organization, the sales channel and the language are taken from the session and the request, never
from what the customer sends.

- A customer writes **one review of a product**, whichever channel they write it on. A second one is
  refused with a link to the first, which they can edit.
- A review has a rating from 1 to 5, and optionally a title (up to 120 characters) and a text (up to
  5,000 characters). Both are stored and shown as plain text.
- It is shown under a public name, by default the customer's first name and the initial of their
  last name ("Anna K."). The customer can choose another, up to 60 characters and without `@`.
- A customer can make **30 writes in 24 hours**: writing, editing and deleting count together. Past
  that the request is refused and says when to try again.
- An edit checks the purchase again and goes through publishing again, so an approved review can go
  back to waiting. It also removes the shop's *edited by the shop* marker. The customer can delete
  their review at any time.

The customer can edit or delete a review even on a channel that no longer collects reviews.

Only the customer can do this. An administrator who is signed in on a customer's behalf can read the
customer's reviews, but cannot write, edit or delete one: a review is the customer's own opinion.

## Verified purchase {#verified-purchase}

A review is marked **Verified purchase** when the customer has an order of the product (or of one of
its variants) that:

- they may read — their own, or any order of their organization with the *view the organization's
  orders* permission;
- was placed before they wrote or last edited the review;
- is paid, or on deferred payment terms;
- was not cancelled, not refunded as a whole and not returned in full.

An order awaiting payment or whose payment failed does not count. A partial return keeps the marker,
and so does a complaint settled with money, in part or in full: that customer bought and used the
product. It makes no difference whether the money went back by bank transfer or through a payment
gateway. An order refunded in full without a complaint does not count.

The purchase is checked again at every edit, in both directions: a review can gain the marker or
lose it. While the **Returns** module is not present nothing counts as returned, so the marker
depends on the orders alone, and the review is noted as checked without returns.

## Publishing {#publishing}

A new or edited review is either published at once or waits for the shop (status *pending*). The
**Publishing of new reviews** setting decides it per sales channel:

| Value | A review is published at once when |
| --- | --- |
| Every review waits for the shop (default) | never |
| Publish verified purchases at once | it has the *Verified purchase* marker |
| Publish every review at once | always |

Whatever the setting, a review waits when its title, text or public name contains a link (`http://`,
`https://` or `www.`) or one of the **Words that hold a review**. The words match whole words,
ignoring letter case and Polish diacritics; a phrase matches its words in order. Nothing is ever
rejected automatically, and **the rating plays no part** in any of these decisions.

## What shoppers see {#what-shoppers-see}

The storefront shows a product's **approved** reviews, newest first, with the count of reviews, the
average rating and how many gave each rating. The counts cover exactly the reviews that can be
listed. A product a shopper may not see has no reviews for them either.

No answer contains an account, an organization or anything else that identifies the author beyond
the public name.

## Settings {#settings}

All of these are set per sales channel, except the words that hold a review, which apply everywhere.

| Setting | Default | What it does |
| --- | --- | --- |
| Collect reviews on this channel | on | Off: the channel shows no reviews and accepts none. |
| Who can write a review | any signed-in customer | *Verified buyers only* refuses a review without a qualifying order. |
| Publishing of new reviews | every review waits for the shop | See [Publishing](#publishing). |
| Reviews shown from | this channel only | *Every sharing channel* shows the reviews of every channel set to share. A channel that keeps its own never shows another's. |
| Review languages shown | every language, page language first | *Page language only* shows and counts only reviews in the page's language. |
| Reviews per page | 10 | From 1 to 50. |
| Average on product lists | on | Off: product lists show no average. |
| Words that hold a review | none | See [Publishing](#publishing). |

## Storefront API {#storefront-api}

| Request | Who | Answers |
| --- | --- | --- |
| `GET /api/v1/product-reviews/products/:productId?page=` | anyone | The approved reviews and their counts |
| `GET /api/v1/product-reviews/summaries?productIds=` | anyone | The count and average of up to 60 products, for product lists |
| `GET /api/v1/product-reviews/products/:productId/eligibility` | signed-in customer | Whether the customer can review the product, and why not |
| `POST /api/v1/product-reviews` | signed-in customer | Writes a review |
| `GET /api/v1/me/product-reviews?page=` | signed-in customer | The customer's own reviews on every channel, with their status |
| `PATCH /api/v1/me/product-reviews/:id` | signed-in customer | Edits the customer's review; needs the version read |
| `DELETE /api/v1/me/product-reviews/:id` | signed-in customer | Deletes the customer's review |

Every answer is for the sales channel of the request. While the module is off every one of them
answers `503 MODULE_DISABLED`.

## What is stored {#what-is-stored}

| Data | Table |
| --- | --- |
| The review: rating, title, text, the author's public name, status, the shop's reply, whether the purchase is verified | `product_reviews` |
| Abuse reports shoppers send about a review | `product_review_reports` |
| Counts per product, sales channel and language: approved reviews, the sum of their ratings and how many gave each rating | `product_review_rating_summaries` |
| When a customer submitted, edited or deleted a review, for the limit of writes in 24 hours | `product_review_author_writes` |

A customer has at most one review of a product. The counts are never adjusted by one: each change
counts the product's approved reviews again, and the daily maintenance corrects a count that no
longer agrees with the reviews.

An administrator limited to chosen organizations reads the reviews written by customers of those
organizations. A review without an author, imported or anonymised, is visible to administrators
without that limit only.

The audit log records which review changed and which fields, never the rating, the text, a name or
the author.

## Anonymised customers {#anonymised-customers}

When a customer account is anonymised, its reviews stay with their rating, text and *verified
purchase* marker, and lose the author's name, the link to the account and organization, and the link
to the order. The abuse reports the customer sent are deleted.

While the module is off it does not hear about an anonymisation, so the names stay stored, though
nothing shows them. The first daily maintenance after the module is switched back on anonymises the
reviews of every account it missed.

## How long data is kept {#retention}

The daily maintenance deletes what is past its period. The periods are fixed.

| Data | Kept |
| --- | --- |
| An abuse report that was dismissed or closed | 180 days after that |
| The internal note on a rejected review | 365 days after the rejection; the review and the reason for the rejection stay |
| The record of a customer's writes | 24 hours |

The maintenance needs a process that runs background jobs. Its queue is
`product-reviews-maintenance`.

## When organizations are merged {#when-organizations-are-merged}

The reviews and reports of the duplicate's customers move to the organization that stays. Nothing a
shopper sees changes. See *Merging duplicate organizations* in the Organizations documentation.
