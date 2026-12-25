---
"@endora-commerce/mod-organizations": minor
---

The approval and rejection e-mails of a company are written in the language recorded on the buyer's
account, with the template of the sales channel the company registered on. They used the default language
and the template of the system-default channel. When the company is no longer connected to that channel,
or the channel is not active or was deleted, the default channel's template is used (issue #3107).

The registration records the channel in the new column `organizations.registered_sales_channel_id`. A
company registered before the upgrade has no such record: its only channel is used, and with several the
default one.
