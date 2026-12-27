---
'@endora-commerce/mod-product-feeds': patch
---

The *Next run* of a product feed no longer shows a time that has passed (issue #3488). It was a copy of the queue's answer, taken when the platform started and when a feed was saved, so after a scheduled run the list and the Settings tab went on naming that run. It is computed from the schedule each time a feed is read now. Storing the copy also moved a feed's `updatedAt` at a start; it no longer does. The column `product_feeds.next_run_at`, which held the copy, stays in the table and is neither read nor written. `nextRunAt` in the API stays as it is.
