---
'@endora-commerce/contracts': minor
---

`KeptDataRetentionPort` (`keptDataRetentionPort`), `KEPT_DATA_RETENTION_YEARS_SETTING`, its default and bounds, and `keptDataDeleteAfter`: how many years data kept after an anonymization stays, and when it may be deleted. `keptCustomerNote` on an order's details in the admin, and the shapes of the reading of such a note.

**Breaking.** `CommunicationConsentPort.proofKeeping()` may answer `null`: the period of the proofs is now the shop's setting, and while it cannot be read nothing is said about it. A caller has to leave the statement out then. `COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS` is deprecated in favour of `DEFAULT_KEPT_DATA_RETENTION_YEARS`.
