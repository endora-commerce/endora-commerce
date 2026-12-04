---
'@endora-commerce/mod-quote-requests': minor
---

**Quote request parties: change the contact, branch or payer** (`specs/199-quote-request-parties/`, Phase 7).

- `PATCH /api/v1/admin/quote-requests/:id/parties` runs `quote_request.change_parties`. A draft may change its contact and branch; a shared quote its contact; an empty payer is filled once in any status. An `Approved` quote whose contact is not a member of the branch (a head-office account, an account that left the branch, or a deleted one) may hand its contact over to an eligible branch member; nothing else changes after the customer's decision. Each write records `parties-changed` or `parties-filled`; a contact change on a shared quote tells the new contact "quote prepared".
- The customer history shows a contact change without names, and never a payer fill or change.
- A head-office contact holding roll-up opens, accepts and rejects a branch quote and is notified; converting it is refused with `409 RFQ_PARTY_CHANGE_NOT_ALLOWED` (`head_office_contact`).
