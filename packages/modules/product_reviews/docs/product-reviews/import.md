---
title: Importing and exporting reviews
description: The product reviews file of the import/export centre — its columns, the check before an import, sending a file again, and how to fill it from Magento 2, Shopware, WooCommerce and Trustpilot.
---

# Importing and exporting reviews

Reviews collected by a previous shop or a review service can be imported from a CSV file, and the
reviews of this shop can be exported to one. Both are on the **Import / export** screen of the admin
panel, under **Product reviews**, while the [Product reviews](./index.md) module is on.

## Who can import and export {#who-can-import}

- **Export** needs the permission **View product reviews**, **import** needs **Import product reviews**.
- An administrator whose role sees only some products can do neither.
- An administrator limited to chosen organizations exports only the reviews written by customers of
  those organizations, and cannot import: an imported review belongs to no organization.

## The columns {#columns}

One row is one review. A file has at most 20,000 rows and 10 MiB; split a larger one. The first line
names the columns, in any order. A column that is not in this table is refused, and so is a file
without a required one.

| Column | Required | What it holds |
| --- | --- | --- |
| `sku` | yes | The SKU of a product, or of a variant; the review then belongs to the variant's product. Upper and lower case matter. |
| `rating` | yes | 1 to 5. A decimal is rounded, a half upwards: 3.5 becomes 4. |
| `title` | no | Up to 120 characters. |
| `body` | no | Up to 5,000 characters of plain text. |
| `author_name` | no | The public name, up to 60 characters and without `@`. Empty: the review is shown as *Anonymous customer*. |
| `created_at` | yes | When the review was written, as `2024-05-31` or `2024-05-31T14:30:00Z`. A time without an offset is read as UTC. Not in the future; a date alone may be today's in any time zone. |
| `language` | yes | A language of the sales channel, for example `pl-PL`. `pl` is enough. |
| `channel` | yes | The **code** of the sales channel. |
| `status` | no | `approved` (also when empty), `pending` or `rejected`. |
| `verified_at_source` | no | `true` or `false` (also when empty). Read the [warning](#verified-at-source) first. |
| `source` | yes | Where the review comes from, for example `magento2`: up to 64 lower-case letters, digits, hyphens and underscores. |
| `external_id` | yes | The review's id there, up to 128 characters. |
| `reply` | no | The shop's answer, up to 2,000 characters. |
| `reply_at` | no | When the shop answered. Empty: the date of the review. |

An imported review keeps its date and has no customer account. It is shown with the marker *Verified
purchase (previous shop)* or *Imported, not verified*, and is never compared with the orders of this
shop. A pending one waits for a decision like any other, without a notification. A rejected one gets
the reason *Other* and an internal note that says it was rejected in the source system.

An `approved` review is shown in the shop as soon as the file is applied. The check for links and
*Words that hold a review* that a customer's review goes through is **not** run on it. If nobody has read the reviews of your
file, set their `status` to `pending` and decide about them on the **Reviews** screen.

### Verified by the previous shop {#verified-at-source}

:::warning

`true` in `verified_at_source` is **your statement** that the previous shop checked that this customer
bought this product. Shoppers see it as *Verified purchase (previous shop)*. Set it only where you hold
evidence of that check, such as the source system's own marker or the order the review was matched with,
and keep that evidence. If you do not have it, leave the column empty. Calling reviews verified without
having checked them is a misleading practice.

:::

## Checking and applying a file {#checking-and-applying}

1. Choose the file. It is only checked; nothing is stored.
2. Read the report. It says how many reviews are new, how many were imported before and how many rows
   are refused, and lists the refused rows with their numbers and reasons. The header is row 1. A review
   with line breaks in its text still counts as one row, so in a text editor the numbers can differ.
3. Choose **Apply**. The new reviews are stored and the averages of their products are counted again.
   Refused rows are left out and do not stop the others.

Correct the refused rows and send the whole file again. A review with the same `source` and
`external_id` is **never imported twice**, so only the corrected ones are added. This also means that
an import does not change a review that is already here. Delete it first, on the **Reviews** screen, if
you want to import it anew.

A large file is stored in batches of 500 rows. If the import breaks off, the batches already stored
stay; send the same file again to add the rest. An import cannot be undone as a whole, so check a
sample of the file first.

The audit log records each batch with its number of imported, repeated, verified and unverified
reviews, never what a review says.

## Exporting {#exporting}

The export has the same columns and holds every review the administrator can read, in every status. A
review written in this shop has the `source` `endora` and its own id as the `external_id`. Imported into
another instance it becomes an imported review there; sent back to this one it changes nothing.
`verified_at_source` is `true` for every review with a verified purchase, here or in a previous shop. The
exported file holds the public names and texts of your customers' reviews, so treat it as personal data.

## From Magento 2 {#magento-2}

| Magento 2 | Column | Note |
| --- | --- | --- |
| `review.review_id` | `external_id` | With `magento2` as the `source` |
| `review.created_at` | `created_at` | Stored in UTC |
| `review.entity_pk_value` → `catalog_product_entity.sku` | `sku` | Only reviews whose `review_entity.entity_code` is `product` |
| `review.status_id` | `status` | 1 is `approved`, 2 is `pending`, 3 is `rejected` |
| `review_detail.title` | `title` | |
| `review_detail.detail` | `body` | |
| `review_detail.nickname` | `author_name` | Customers sometimes type an e-mail address here; such a row is refused |
| `review_detail.store_id` | `channel`, `language` | You decide which sales channel stands for a store view; its language is `general/locale/code` in `core_config_data` |
| `rating_option_vote.value` | `rating` | A review can rate several things; the average of its votes is taken |
| `review_store` | — | A review shown in several store views is imported once. To show it on several channels, use the setting *Reviews shown from* |
| — | `verified_at_source` | Magento has no such marker; leave `false` |

This query (MySQL 8) writes the columns for one store view. Run it once per store view, each time with
that store's id, language and channel code, and save the result as CSV:

```sql
SELECT p.sku,
       ROUND(AVG(v.value)) AS rating,
       d.title, d.detail AS body, d.nickname AS author_name,
       DATE_FORMAT(r.created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_at,
       'pl-PL' AS language, 'your-channel-code' AS channel,
       CASE r.status_id WHEN 1 THEN 'approved' WHEN 2 THEN 'pending' ELSE 'rejected' END AS status,
       'false' AS verified_at_source, 'magento2' AS source, r.review_id AS external_id,
       '' AS reply, '' AS reply_at
FROM review r
JOIN review_entity e ON e.entity_id = r.entity_id AND e.entity_code = 'product'
JOIN review_detail d ON d.review_id = r.review_id
JOIN catalog_product_entity p ON p.entity_id = r.entity_pk_value
LEFT JOIN rating_option_vote v ON v.review_id = r.review_id
WHERE d.store_id = 1
GROUP BY r.review_id, p.sku, d.title, d.detail, d.nickname, r.created_at, r.status_id;
```

A Magento review without a rating has no row in `rating_option_vote`, so its `rating` is empty and the
row is refused.

## From other systems {#other-systems}

Fill the same columns from the system's own export. Names below can differ between versions, so
compare them with your data.

| Column | Shopware 6 (`product_review`) | WooCommerce (comments of the type `review`) | Trustpilot (product reviews) |
| --- | --- | --- | --- |
| `external_id` | `id`, as hexadecimal text | `comment_ID` | The review's id |
| `sku` | `product_number` of the product | `_sku` of the product | The SKU sent with the invitation |
| `rating` | `points` | `rating` in the comment's meta data | The number of stars |
| `title` | `title` | none | none |
| `body` | `content` | `comment_content` | The text of the review |
| `author_name` | `external_user` | `comment_author` | The consumer's display name |
| `created_at` | `created_at` | `comment_date_gmt` | The date of the review |
| `status` | `status`: 1 is `approved`, 0 is `pending` | `comment_approved`: 1 is `approved`, 0 is `pending`; leave out spam and trash | `approved` for published reviews |
| `reply` | `comment` | The shop's answer is a comment of its own | The company's reply |

Before you import reviews from a review service, check that your agreement with it lets you show them in
your own shop.
