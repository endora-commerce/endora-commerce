---
"@endora-commerce/mod-newsletter": patch
---

Every operator change to a newsletter tag, custom field, e-mail block, campaign or automation now runs as one Command on the Command Bus, so the change and its one audit entry commit together and the bus resolves the operator. The action names are unchanged (`newsletter_tag.*`, `newsletter_custom_field.*`, `newsletter_email_block.*`, `newsletter_campaign.*`, `newsletter_automation.*`). The entries hold names only: ids, codes, statuses, versions, counts and the names of the changed fields, never a name, label, description, subject or content. Deleting a tag, custom field or block records the deleted code or key.

`NewsletterTagService`, `NewsletterCustomFieldService`, `NewsletterEmailBlockService`, `NewsletterCampaignService` and `NewsletterAutomationService` take a `commandBus` in place of the optional audit port.
