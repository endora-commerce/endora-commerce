---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-newsletter": minor
---

A newsletter campaign now ends in a status that says what happened to its e-mails (issue #1394). `campaignStatusSchema` (`CampaignStatus`) gains `partially_failed` and `failed`: once no send record is left queued, a dispatched campaign ends `sent` when no send failed, `partially_failed` when some did, and `failed` when every one did. A consumer that switches over `CampaignStatus` needs a branch for the two new values. Before this change a campaign sent through the queue stayed `sending`, and one dispatched inline ended `sent` even when every send failed.

`providerConfigSchema` (`ProviderConfig`, the reply of `GET` and `PUT /api/v1/admin/newsletter/provider`) gains `configured: boolean`: whether a campaign can be sent now, the same answer the send is refused on with `NEWSLETTER_PROVIDER_NOT_CONFIGURED`. The campaign editor reads it to warn before **Send**.
