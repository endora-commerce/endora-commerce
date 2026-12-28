---
"@endora-commerce/platform": patch
---

`StorefrontRevalidator`: a storefront that does not answer a revalidation call in time is paused for 30 seconds (`pauseMs`), so the calls that follow return at once instead of each waiting out its own timeout. Pauses are kept per storefront base URL. The tags skipped during a pause are not sent again: their pages refresh at their own cache time. One warning per pause, written when it ends, gives the timed-out call's tags, the number of calls and tags skipped and a few examples. Every revalidation warning now carries the tag count and at most five example tags instead of every tag (#3014).
