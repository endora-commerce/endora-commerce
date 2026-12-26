---
"@endora-commerce/mod-organizations": minor
---

An invitation to a company opens the shop of the sales channel it was sent on (its *Storefront URL*, else `STOREFRONT_BASE_URL`). It opened `STOREFRONT_BASE_URL` whatever the channel. The module serves the new `organizationMailChannelPort`.

An e-mail to a company that has left the channel it registered on, or whose channel is switched off, uses the only active channel it is connected to. It used the default channel. This is also true of the approval and rejection e-mails.
