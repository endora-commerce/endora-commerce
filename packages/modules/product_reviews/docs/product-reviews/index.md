---
title: Product reviews
description: Ratings and texts signed-in customers write about products — how they are stored, counted and anonymised.
---

# Product reviews

The **Product reviews** module (`product_reviews`) is where ratings and texts customers write about
products live. A review belongs to a product, never to one of its variants, and carries the sales
channel and the language it was written in.

:::note

This version of the module holds the data and looks after it. It has no screen, no public API and
nothing to show in the storefront yet, so there is no reason to switch it on.

:::

## Switching the module on and off {#switching-the-module}

The module is **off** on a fresh installation. The switch is on the **Modules** screen of the admin
panel (`/platform/modules`), and the setting behind it is `product_reviews.enabled`.

Switching the module off deletes nothing: reviews, reports and settings stay in the database and are
there when it is switched back on. Removing the module for good drops its tables with everything in
them.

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
