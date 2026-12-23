---
"@endora-commerce/mod-product-feeds": patch
---

The setting `product_feeds.taxonomy_fetch_cron` is validated when it is saved: a value that is not a cron expression with five fields is refused with `422 PRODUCT_FEED_TAXONOMY_SCHEDULE_INVALID` and a message in English or Polish. A stored value that is not valid is ignored: the default schedule is used and a warning is logged. A failure to update the schedule is logged as well.
