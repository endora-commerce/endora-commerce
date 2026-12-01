---
'@endora-commerce/mod-related-payers': patch
---

Creating a payer Organization (`POST /api/v1/admin/organizations/:id/related-payers/new-organization` and `POST /api/v1/admin/related-payers/requests/:id/create-organization`) now calls `organizationCommandPort.create` instead of `organizationWritePort.create`, which is removed in 0.114.0 (`specs/186-aggregate-ports/` US12). The same `organization.create` Command runs with the same input, so the entry and the refusals are unchanged.
