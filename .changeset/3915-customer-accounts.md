---
'@endora-commerce/mod-customer-accounts': minor
---

Erasure passes of other modules may call `findById`, `findVerifiedByEmails` and `listFullyAnonymizedOrganizations` of `customerAccountReadPort`, and `archive` of `consentProofArchivePort` (`erasurePorts.grants`).
