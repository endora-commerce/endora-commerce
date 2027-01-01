---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-customer-accounts': minor
'@endora-commerce/mod-admin-notifications': minor
---

**Breaking.** Two published ports gain a required member (#3914). A replacement of `customerAccountReadPort` must add `listFullyAnonymizedOrganizations(organizationIds)`: of the given organizations, the ones that have an account and whose accounts are all anonymised, each with its oldest account. A replacement of `adminNotificationRecordPort` must add `rewordBySubjectWithin(em, input)`: it puts another sentence in place of what the entries of one kind say about a subject. Callers need no change. `UpdateOpportunityEventRequestSchema` gains the optional `expectedUpdatedAt`.
