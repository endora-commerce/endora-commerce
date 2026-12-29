---
"@endora-commerce/platform": patch
---

`StorefrontRevalidator`: a storefront that does not answer a revalidation call in time is paused for 30 seconds (`pauseMs`), so the calls that follow return at once instead of each waiting out its own timeout. Pauses are kept per storefront base URL. The pause holds the tags of the timed-out call and of the calls it skipped, once each and up to 2,000, and sends them in one call when it ends. If that call times out too, a new pause keeps those tags for one more send; after that, and beyond 2,000 tags, they refresh at their own cache time. A pause logs one warning when it starts and, if it skipped or dropped anything, a second when it ends with the counts. Every revalidation warning now carries the tag count and at most five example tags instead of every tag (#3014).
