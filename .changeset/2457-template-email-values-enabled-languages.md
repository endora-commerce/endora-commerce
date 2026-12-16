---
"@endora-commerce/mod-organizations": patch
"@endora-commerce/mod-returns": patch
"@endora-commerce/mod-quote-requests": patch
---

The values a template e-mail carries follow every enabled language, not only English and Polish.
The role in an organization invitation (`organizations`) is named in the system-default sales
channel's language when it is enabled. The kind of a return or complaint (`returns`) is read from
the module's translations, new keys `notifications.kind.return` and `notifications.kind.complaint`,
so an operator's translation applies; its status, and the sales channel in a quote request e-mail
(`quote_requests`), are named in the e-mail's language, then by a name stored for the same primary
language, then by the default name, then in English. A quote request e-mail names a channel with
none of these by its code rather than by a name in a third language. A language that is not enabled
reads English.
