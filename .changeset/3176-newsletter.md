---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-newsletter': minor
---

A newsletter consent record keeps the sales channel it was given in, and a subscriber keeps a language. Both come from the sign-up, or from `salesChannelId` and the new `language` of `POST /api/v1/admin/newsletter/subscribers`; a sales channel or a language the platform does not have is refused with `422`. The same consent text given in another sales channel is recorded as a consent of its own. The subscriber's page and the API show both, and in the CSV export `consents` has `salesChannelId` and a last column `language` is new. Consents and subscribers from before the upgrade keep both unknown. Who receives a campaign does not change.
