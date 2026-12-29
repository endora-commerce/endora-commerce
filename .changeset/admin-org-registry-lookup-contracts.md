---
"@endora-commerce/contracts": minor
---

New: `adminRegistryLookupRequestSchema`, `adminRegistryLookupResponseSchema` and `adminRegistryLookupCompanySchema`, with the types `AdminRegistryLookupRequest`, `AdminRegistryLookupResponse` and `AdminRegistryLookupCompany` — the shapes of `POST /api/v1/admin/organizations/registry-lookup`, the company registry lookup of the admin *New organization* form. The request is the registration lookup's; the answer names the company in the form's fields (`name`, `street`, `postalCode`, `city`, `country`, `vatStatus`, `activityStatus`) and carries no `lookupId`.
