---
'@endora-commerce/contracts': minor
---

**Breaking.** `CommunicationConsentPort` gains a required method, `proofKeeping()`: an implementation of the
port, or a test double that implements the whole interface, has to add it and answer `{ years, addressKept }`.
Issue #3755 — `communicationConsentProofKeepingSchema` (`{ years, addressKept }`) and the optional
`proofKeeping` field it fills in `myCommunicationConsentsSchema` (`GET /api/v1/me/communication-consents`)
and `adminCustomerCommunicationConsentsResponseSchema`, which now also exports its type
`AdminCustomerCommunicationConsentsResponse`. `CommunicationConsentPort` gains `proofKeeping()`: for how
many years an account's consents are kept as proof once it is anonymised, and whether with the address.
`customer_accounts` is the port's only provider.
