---
'@endora-commerce/mod-product-feeds': patch
---

A feed whose stored schedule is not a valid cron expression (`0,0 3 * * *`, saved before the move to BullMQ 6) no longer keeps the scheduler an older release left in Redis (issue #3486). BullMQ 6 could neither run the job of that scheduler nor drop it, so it returned to the queue again and again, and the list of feeds went on naming a next run. The start of the platform now removes the scheduler and writes the id and the name of the feed to the log. A job of it that was already due when the platform started runs once and ends. The *Next run* column of the list says *Schedule not valid*. The feed is generated again once its schedule is saved without the repeat. The taxonomy check behaves the same way: a due job of a `product_feeds.taxonomy_fetch_cron` value that repeats a value runs once, and the default schedule takes over.
