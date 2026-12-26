---
'@endora-commerce/mod-newsletter': patch
---

A newsletter subscriber follows its address (#3413). When another customer account has verified the address of a subscriber, the subscriber goes to that account, with its status, tags and consent records unchanged and an audit entry that says `fromAnotherAccount`. The account that had the address before can no longer end the subscription, and deleting or anonymising it leaves the subscriber alone.
