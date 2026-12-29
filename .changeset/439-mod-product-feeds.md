---
"@endora-commerce/mod-product-feeds": minor
---

A feed can be generated before its schedule when a product starts or stops being sellable. The switch is on the feed's Settings tab and is off by default (#439).

- It counts a product's status (also in one channel or language), publication dates, audience, visibility, archiving, deletion, and joining or leaving the feed's sales channel. A change of category, attribute, price or stock waits for the schedule.
- The run starts after five minutes without another such change, or thirty minutes after the first; early runs of a feed are at least an hour apart, or ten times its last run's duration. None starts when the scheduled run is due within thirty minutes.
- The feed's page shows that a change is waiting and when the run starts at the earliest; the run list shows the trigger "Early".

A migration adds four columns to `product_feeds`.
