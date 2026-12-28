---
"@endora-commerce/mod-newsletter": minor
---

New event `newsletter.subscriber_confirmed.v1`: a double opt-in subscriber followed the link and is now active (#1898). The payload has `subscriberId`, `email` and `salesChannelId`. It is emitted once, after the confirmation has committed; a link opened again emits nothing. `newsletter.subscribed.v1` is unchanged, so "is now subscribed" is that event with the status `active`, or this one.
