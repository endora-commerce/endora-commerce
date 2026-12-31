---
'@endora-commerce/contracts': minor
---

Issue #3755 — `communicationConsentProofKeepingSchema` (`{ years, addressKept }`) and the optional
`proofKeeping` field it fills in `myCommunicationConsentsSchema` (`GET /api/v1/me/communication-consents`)
and `adminCustomerCommunicationConsentsResponseSchema`, which now also exports its type
`AdminCustomerCommunicationConsentsResponse`. `CommunicationConsentPort` gains `proofKeeping()`: for how
many years an account's consents are kept as proof once it is anonymised, and whether with the address.
`customer_accounts` is the port's only provider; a test double of yours that implements the whole interface
needs the method.
