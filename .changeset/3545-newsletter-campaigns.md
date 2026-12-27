---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-newsletter': patch
---

A cancelled newsletter campaign is no longer sent at its scheduled time, and one that is scheduled again goes out once, at the new time. Campaigns scheduled before the upgrade are sent as planned.

`POST /api/v1/admin/newsletter/campaigns/:id/send` refuses a campaign that is neither a draft nor scheduled with `422 NEWSLETTER_CAMPAIGN_NOT_SENDABLE`. A campaign whose job was lost is queued again within ten minutes; one that is more than 24 hours late by then ends as `failed`.
