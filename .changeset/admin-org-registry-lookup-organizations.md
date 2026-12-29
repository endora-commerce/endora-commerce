---
"@endora-commerce/mod-organizations": minor
---

*New organization* in the admin has a *Fetch company data* button beside the tax ID. It asks the public company registries (GUS REGON and the VAT White List for a Polish NIP, VIES for another EU VAT number) and fills the name and registered address fields that are still empty or still hold what an earlier fetch filled; a value typed by hand is kept and named in the message under the field, a field a form override hides or locks is never filled, and a fetch for another tax ID that finds nothing empties what the previous fetch filled. It never saves the form. Behind it is `POST /api/v1/admin/organizations/registry-lookup`, gated by `customers:manage`, limited to 30 lookups per administrator per 10 minutes and to a third of each registry's platform-wide budget, and independent of the storefront's `organizations.registration.registry_lookup_enabled` switch; it shares the registration lookup's cache.
