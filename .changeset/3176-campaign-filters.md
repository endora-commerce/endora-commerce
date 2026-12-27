---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-newsletter': minor
---

A newsletter campaign can be narrowed to the subscribers who gave their marketing consent in its sales channel (`audienceByChannel`) and to those whose language is the campaign's (`audienceByLanguage`). Both are off by default, so existing campaigns are unchanged. Subscribers whose channel or language was never recorded are left out, and the editor shows how many. `POST /api/v1/admin/newsletter/campaigns/audience-estimate` counts an audience before it is saved.

A filtered campaign is refused with `422 NEWSLETTER_CAMPAIGN_AUDIENCE_EMPTY` when nobody passes, and with `422 NEWSLETTER_CAMPAIGN_CHANNEL_UNAVAILABLE` when its channel was deleted or is switched off. A failed campaign says why on its page (`failureReason`).

A public sign-up form sets a subscriber's language when none is known, and changes a known one only once the confirmation link is followed. A signed-in customer changes it as before.

Saving a campaign with a `salesChannelId` the platform does not have is now refused with 422, and `null` takes the channel off a campaign.
