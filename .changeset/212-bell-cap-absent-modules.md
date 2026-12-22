---
'@endora-commerce/mod-admin-notifications': patch
---

`@endora-commerce/mod-admin-notifications`: the unread cap (50 entries per audience) leaves out the entries of a module that is not present now. While a module is switched off, its bell entries are hidden; they no longer use up a person's cap and are no longer archived meanwhile, so they come back as they were when the module does. Once the module is back, they count again. The optional `adminNotificationsModule()` composition passes its `presentModuleIds` to the service; a service built without it counts every entry, as before.
