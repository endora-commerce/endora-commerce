---
'@endora-commerce/mod-customer-accounts': minor
---

Erasure passes of other modules may ask `customerAccountReadPort.findVerifiedByEmails` and call `consentProofArchivePort.archive` (`erasurePorts.grants`).
