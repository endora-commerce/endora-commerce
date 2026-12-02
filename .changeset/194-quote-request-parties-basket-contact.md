---
'@endora-commerce/mod-quote-requests': patch
---

**Quote request parties: a basket needs a branch user** (`specs/194-quote-request-parties/`, FR-009b fallback B).

`POST /api/v1/admin/quote-requests/:id/prepare-customer-basket` refuses `409 RFQ_PARTY_CHANGE_NOT_ALLOWED`, token `head_office_contact_basket`, when the quote's contact is a head-office account that is not a member of the quote's branch. Nothing is prepared. The new sentence (en, pl) tells the operator to change the contact to a branch account first, or to let the branch order itself.
