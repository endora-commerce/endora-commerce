---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-newsletter': minor
---

**Breaking.** Creating or changing a newsletter campaign with a `salesChannelId` the platform does not have is refused with `422 VALIDATION_FAILED` and `details` of `[{ path: 'salesChannelId', issue: 'unknown_channel' }]`; before, any id was stored. Send the id of an existing sales channel, or none. The new channel filter without a sales channel is refused the same way, with the issue `required`. `null` takes the channel off a campaign.

**Breaking.** A campaign no longer goes to subscribers whose active marketing consents were all given in other sales channels than its own (the default channel for a campaign without one). This holds for existing and scheduled campaigns too. Subscribers with no marketing consent recorded, or with one whose channel is not known, still get it.

A campaign can be narrowed to the subscribers who gave their marketing consent in its sales channel (`audienceByChannel`) and to those whose language is the campaign's (`audienceByLanguage`). Both are off by default. The editor shows how many subscribers the campaign reaches and how many are left out, and why (`audienceLeftOut`). `POST /api/v1/admin/newsletter/campaigns/audience-estimate` counts an audience before it is saved.

A filtered campaign is refused with `422 NEWSLETTER_CAMPAIGN_AUDIENCE_EMPTY` when nobody passes, and with `422 NEWSLETTER_CAMPAIGN_CHANNEL_UNAVAILABLE` when its channel was deleted or is switched off: when it is sent or scheduled, and when a scheduled one is changed. A failed campaign says why on its page (`failureReason`).

A public sign-up form sets a subscriber's language when none is known, and changes a known one only once the confirmation link is followed; under single opt-in there is no such link, and it stays. A signed-in customer changes it as before.
