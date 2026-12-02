---
'@endora-commerce/mod-quote-requests': minor
---

**Quote request parties: change the contact, branch or payer** (`specs/194-quote-request-parties/`, Phase 7).

- `PATCH /api/v1/admin/quote-requests/:id/parties` runs `quote_request.change_parties`. A draft may change its contact and branch; a shared quote its contact; an empty payer is filled once in any status. An `Approved` quote's head-office contact may hand over to a branch member. Each write records `parties-changed` or `parties-filled`; a contact change on a shared quote tells the new contact "quote prepared".
- The customer history shows a contact change without names, and never a payer fill or change.
- A head-office contact holding roll-up opens, accepts and rejects a branch quote and is notified; converting it is refused with `409 RFQ_PARTY_CHANGE_NOT_ALLOWED` (`head_office_contact`).
