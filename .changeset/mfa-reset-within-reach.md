---
"@endora-commerce/mod-mfa": minor
---

`POST /api/v1/admin/customers/:customerId/mfa/reset` resolves the buyer within the acting administrator's reach before it removes anything: a buyer outside the administrator's organizations, or one that does not exist, is answered `404 NOT_FOUND`, and the enrolment is kept. `POST /api/v1/admin/mfa/reset-bulk` answers `404` for an `organizationId` outside the reach and skips such a buyer among `customerIds`, counting it in `skipped`. `MfaModuleOptions` gains a required `resolveCustomerOrganization`, which the module's own composition supplies.
