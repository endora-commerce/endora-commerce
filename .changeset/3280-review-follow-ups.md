---
'@endora-commerce/platform': patch
'@endora-commerce/contracts': patch
'@endora-commerce/mod-url-redirects': patch
---

Removing an entity from its last sales channel with `fallbackToDefault` moves it to the default channel, and `sales_channels.membership_changed` is now emitted for the default channel (`add`) as well as for the channel it left. Search, menus, sitemaps and redirects of the default channel no longer wait for their next periodic pass.

In the redirect tester, a hop through a former product or blog address names the row of the redirect list whatever the letter case or percent-encoding of the tested address.
