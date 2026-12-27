---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-newsletter': minor
---

**Breaking.** A newsletter automation no longer writes to subscribers whose active marketing consents were all given in other sales channels than its own (the default channel for an automation without one): the rule of the campaigns. They do not enter it, and the consent is asked for again before each e-mail, so the run of a subscriber already inside an existing automation ends there and counts as `cancelled`. Subscribers with no marketing consent recorded, or with one whose channel is not known, still get the e-mails.

**Breaking.** Creating or changing an automation with a `salesChannelId` the platform does not have is refused with `422 VALIDATION_FAILED` and `details` of `[{ path: 'salesChannelId', issue: 'unknown_channel' }]`; before, any id was stored. Send the id of an existing sales channel, or none. `null` takes the channel off an automation.

An active subscriber who signs up in the automation's sales channel for the first time newly matches it, unless they were in it before. The automation builder has a field for the sales channel in a shop with more than one.
