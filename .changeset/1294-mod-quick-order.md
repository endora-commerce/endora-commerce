---
"@endora-commerce/mod-quick-order": patch
---

The ordering defaults on an organization's page offer an address as soon as it is added on the same page, without a reload. A deleted address is no longer kept in them: the field is empty and says why, and saving the page no longer fails with `403 ADDRESS_NOT_OWNED`. The same holds on the storefront's *Preferences* page after a buyer deletes an address (#1294).
