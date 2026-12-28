---
'@endora-commerce/contracts': minor
'@endora-commerce/admin-kit': minor
'@endora-commerce/mod-newsletter': minor
---

**Breaking.** A newsletter automation no longer writes to subscribers whose active marketing consents were all given in other sales channels than its own: the rule of the campaigns. They do not enter it, and the consent is asked for again before each e-mail, so the run of a subscriber already inside ends there and counts as `cancelled`. An automation without a sales channel goes by the default one; in a shop with more than one active channel it holds the e-mails to the subscribers of the others until a channel is chosen. An e-mail held for seven days is not sent: that run ends as `expired`, and under the re-entry policy `once` the subscriber does not enter the automation again. Choose a channel for such automations within seven days of the upgrade. Subscribers with no marketing consent recorded, or with one whose channel is not known, still get the e-mails.

**Breaking.** Creating or changing an automation with a `salesChannelId` the platform does not have is refused with `422 VALIDATION_FAILED` and `details` of `[{ path: 'salesChannelId', issue: 'unknown_channel' }]`; before, any id was stored. Send the id of an existing sales channel, or none. `null` takes the channel off an automation.

An active subscriber who signs up in the automation's sales channel for the first time newly matches it, unless they were in it before. The automation builder has a field for the sales channel in a shop with more than one, and the list says which automations have none. The list of automations carries `salesChannelId`; `SalesChannelOption` and `useSalesChannelOptions` can say which channel is the default (`systemDefault`).
